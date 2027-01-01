export default function BankingPage() {
  return (
    <div>
      <h1 className="text-2xl font-bold mb-4">Banking</h1>
      <p className="text-gray-600 mb-2">Bank account and transaction models exist, and integration mappings can route provider events into journals. A full banking connection/reconciliation UI is not yet implemented in this web pass.</p>
      <p className="text-sm text-gray-500">No bank balances or transactions are shown here unless loaded from a real connected source.</p>
    </div>
  );
}
