import { useDropzone } from "react-dropzone";
import { useState } from "react";
import "./Upload.css";

function Upload({ onFileUpload, multiple = true }) {
  const [files, setFiles] = useState([]);
  const [rejections, setRejections] = useState([]);

  const { getRootProps, getInputProps, isDragActive } = useDropzone({
    accept: {
      "application/pdf": [".pdf"],
      "image/jpeg": [".jpg", ".jpeg"],
      "image/png": [".png"],
    },
    maxSize: 20 * 1024 * 1024,
    maxFiles: multiple ? 10 : 1,
    multiple,
    onDrop: (acceptedFiles, fileRejections) => {
      const nextFiles = multiple ? [...files, ...acceptedFiles] : acceptedFiles;
      setFiles(nextFiles);
      setRejections(
        fileRejections.map(({ file, errors }) =>
          `${file.name}: ${errors.map((error) => error.message).join(", ")}`
        )
      );
      if (acceptedFiles.length) onFileUpload(nextFiles);
    },
    onDropRejected: (fileRejections) => {
      setRejections(
        fileRejections.map(({ file, errors }) =>
          `${file.name}: ${errors.map((error) => error.message).join(", ")}`
        )
      );
    },
  });

  return (
    <div className="upload-container">
      <div
        {...getRootProps({
          className: `dropzone${isDragActive ? " dropzone-active" : ""}`,
        })}
      >
        <input {...getInputProps()} />
        <div className="upload-box">
          <span className="upload-icon">📤</span>
          <p>{isDragActive ? "Drop your files here" : "Drag & drop or click to upload"}</p>
          <small>
            PDF, JPG, JPEG, or PNG.{" "}
            {multiple ? "Up to 10 files" : "One file"}, 20 MB combined.
          </small>
        </div>
      </div>

      {files.length > 0 && (
        <ul className="file-list">
          {files.map((file, index) => (
            <li key={`${file.name}-${file.lastModified}-${index}`}>
              <span>{file.name}</span>
              <button
                type="button"
                aria-label={`Remove ${file.name}`}
                onClick={(event) => {
                  event.stopPropagation();
                  const nextFiles = files.filter((_, fileIndex) => fileIndex !== index);
                  setFiles(nextFiles);
                  onFileUpload(nextFiles);
                }}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      {rejections.length > 0 && (
        <ul className="upload-errors" role="alert">
          {rejections.map((message) => <li key={message}>{message}</li>)}
        </ul>
      )}
    </div>
  );
}

export default Upload;
