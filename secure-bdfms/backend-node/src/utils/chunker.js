/**
 * Splits a file buffer into fixed-size blocks, mirroring HDFS-style
 * block splitting (default block size here is small since this is a
 * single-machine simulation - real HDFS uses 128MB/256MB blocks).
 */

function splitIntoChunks(buffer, chunkSizeBytes) {
  const chunks = [];
  for (let offset = 0; offset < buffer.length; offset += chunkSizeBytes) {
    chunks.push(buffer.subarray(offset, offset + chunkSizeBytes));
  }
  if (chunks.length === 0) chunks.push(Buffer.alloc(0)); // handle empty file
  return chunks;
}

function reassembleChunks(chunkBuffers) {
  return Buffer.concat(chunkBuffers);
}

module.exports = { splitIntoChunks, reassembleChunks };
