const axios = require("axios");

const NAMENODE_URL = process.env.NAMENODE_URL || "http://localhost:5000";

async function planWrite(fileId, numChunks) {
  const res = await axios.post(`${NAMENODE_URL}/file/plan-write`, {
    file_id: fileId,
    num_chunks: numChunks
  });
  return res.data.plan; // [{chunk_id, targets: [datanode urls]}]
}

async function commitFile({ fileId, filename, owner, size, chunks, checksum }) {
  const res = await axios.post(`${NAMENODE_URL}/file/commit`, {
    file_id: fileId,
    filename,
    owner,
    size,
    chunks,
    checksum,
    encrypted: true
  });
  return res.data;
}

async function getFileLocations(fileId) {
  const res = await axios.get(`${NAMENODE_URL}/file/${fileId}/locations`);
  return res.data; // { meta, chunk_plan: [{chunk_id, replicas}] }
}

async function listFiles(owner) {
  const res = await axios.get(`${NAMENODE_URL}/file`, { params: { owner } });
  return res.data.files;
}

async function deleteFile(fileId) {
  const res = await axios.delete(`${NAMENODE_URL}/file/${fileId}`);
  return res.data;
}

async function clusterStatus() {
  const res = await axios.get(`${NAMENODE_URL}/cluster/status`);
  return res.data;
}

module.exports = {
  planWrite,
  commitFile,
  getFileLocations,
  listFiles,
  deleteFile,
  clusterStatus
};
