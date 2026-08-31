const express = require("express");
const multer = require("multer");
const axios = require("axios");
const { v4: uuidv4 } = require("uuid");

const { authenticate } = require("../middleware/auth");
const { splitIntoChunks, reassembleChunks } = require("../utils/chunker");
const { encryptChunk, decryptChunk, sha256 } = require("../utils/encryption");
const namenode = require("../services/namenodeClient");
const { reportEvent } = require("../services/idsClient");

const router = express.Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 500 * 1024 * 1024 } });

const CHUNK_SIZE = parseInt(process.env.CHUNK_SIZE_BYTES || "1048576", 10);

router.use(authenticate);

/**
 * POST /files/upload
 * 1. Split file into chunks
 * 2. Encrypt each chunk (AES-256-GCM)
 * 3. Ask NameNode where each chunk (and its replicas) should live
 * 4. Push encrypted chunk bytes to every target DataNode
 * 5. Commit final metadata (filename, checksum, chunk list) to NameNode
 */
router.post("/upload", upload.single("file"), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: "No file provided" });

    const fileId = uuidv4();
    const rawBuffer = req.file.buffer;
    const checksum = sha256(rawBuffer);
    const rawChunks = splitIntoChunks(rawBuffer, CHUNK_SIZE);
    const encryptedChunks = rawChunks.map(encryptChunk);

    const plan = await namenode.planWrite(fileId, encryptedChunks.length);

    // Write each chunk to all of its replica targets in parallel.
    await Promise.all(
      plan.map((chunkPlan, idx) =>
        Promise.all(
          chunkPlan.targets.map((datanodeUrl) =>
            axios.put(`${datanodeUrl}/chunk/${chunkPlan.chunk_id}`, encryptedChunks[idx], {
              headers: { "Content-Type": "application/octet-stream" }
            })
          )
        )
      )
    );

    const chunkIds = plan.map((p) => p.chunk_id);
    await namenode.commitFile({
      fileId,
      filename: req.file.originalname,
      owner: req.user.username,
      size: rawBuffer.length,
      chunks: chunkIds,
      checksum
    });

    await reportEvent({
      type: "file_upload",
      user: req.user.username,
      fileId,
      filename: req.file.originalname,
      size: rawBuffer.length,
      chunkCount: chunkIds.length,
      timestamp: Date.now()
    });

    res.status(201).json({
      status: "uploaded",
      fileId,
      filename: req.file.originalname,
      size: rawBuffer.length,
      chunks: chunkIds.length,
      replicationFactor: plan[0] ? plan[0].targets.length : 0,
      checksum
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Upload failed", detail: err.message });
  }
});

/**
 * GET /files/:fileId/download
 * 1. Ask NameNode where each chunk lives
 * 2. Fetch each chunk from the first available replica (fault tolerance)
 * 3. Decrypt each chunk
 * 4. Reassemble and verify checksum before streaming to client
 */
router.get("/:fileId/download", async (req, res) => {
  try {
    const { fileId } = req.params;
    const { meta, chunk_plan } = await namenode.getFileLocations(fileId);

    if (meta.owner !== req.user.username && req.user.role !== "admin") {
      return res.status(403).json({ error: "Not authorized to access this file" });
    }

    const decryptedChunks = [];
    for (const chunk of chunk_plan) {
      let fetched = false;
      for (const replicaUrl of chunk.replicas) {
        try {
          const resp = await axios.get(`${replicaUrl}/chunk/${chunk.chunk_id}`, {
            responseType: "arraybuffer"
          });
          decryptedChunks.push(decryptChunk(Buffer.from(resp.data)));
          fetched = true;
          break; // got it from this replica, no need to try others
        } catch (e) {
          continue; // try next replica - this is the fault-tolerance path
        }
      }
      if (!fetched) {
        return res.status(500).json({ error: `Chunk ${chunk.chunk_id} unavailable on all replicas` });
      }
    }

    const fullFile = reassembleChunks(decryptedChunks);
    const checksum = sha256(fullFile);

    if (checksum !== meta.checksum) {
      await reportEvent({
        type: "integrity_violation",
        fileId,
        user: req.user.username,
        timestamp: Date.now()
      });
      return res.status(500).json({ error: "Integrity check failed - file may be corrupted or tampered with" });
    }

    await reportEvent({ type: "file_download", user: req.user.username, fileId, timestamp: Date.now() });

    res.set("Content-Disposition", `attachment; filename="${meta.filename}"`);
    res.send(fullFile);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Download failed", detail: err.message });
  }
});

router.get("/", async (req, res) => {
  const files = await namenode.listFiles(req.user.role === "admin" ? undefined : req.user.username);
  res.json({ files });
});

router.delete("/:fileId", async (req, res) => {
  const result = await namenode.deleteFile(req.params.fileId);
  await reportEvent({ type: "file_delete", user: req.user.username, fileId: req.params.fileId, timestamp: Date.now() });
  res.json(result);
});

module.exports = router;
