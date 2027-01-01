export default function DocumentsPage() {
  return (
    <div>
      <h1 className="text-2xl font-bold mb-4">Documents</h1>
      <p className="text-gray-600 mb-2">Document records and attachments are supported by the API/data model, but a full upload/review UI is not yet implemented in this web pass.</p>
      <p className="text-sm text-gray-500">Use the API endpoints for document metadata and storage operations; do not assume OCR/extraction results without a configured extractor.</p>
    </div>
  );
}
