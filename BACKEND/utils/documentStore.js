const mongoose = require("mongoose");
const { GridFSBucket, ObjectId } = require("mongodb");

function getBucket() {
  if (mongoose.connection.readyState !== 1 || !mongoose.connection.db) {
    throw new Error("MongoDB must be connected before storing documents");
  }

  return new GridFSBucket(mongoose.connection.db, {
    bucketName: "evaluationDocuments",
  });
}

function storeDocument(buffer, filename, contentType) {
  const bucket = getBucket();
  const upload = bucket.openUploadStream(filename, {
    contentType,
  });

  return new Promise((resolve, reject) => {
    upload.once("error", reject);
    upload.once("finish", () => resolve(upload.id));
    upload.end(buffer);
  });
}

function getDocumentStream(fileId) {
  if (!ObjectId.isValid(String(fileId))) {
    throw new Error("Invalid document ID");
  }

  return getBucket().openDownloadStream(new ObjectId(String(fileId)));
}

function getDocumentBuffer(fileId) {
  const stream = getDocumentStream(fileId);
  const chunks = [];

  return new Promise((resolve, reject) => {
    stream.on("data", (chunk) => chunks.push(chunk));
    stream.once("error", reject);
    stream.once("end", () => resolve(Buffer.concat(chunks)));
  });
}

function deleteDocument(fileId) {
  if (!ObjectId.isValid(String(fileId))) {
    return Promise.resolve();
  }

  return getBucket().delete(new ObjectId(String(fileId)));
}

module.exports = {
  storeDocument,
  getDocumentStream,
  getDocumentBuffer,
  deleteDocument,
};
