"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { QuoteForm } from "./quote-form";
import { QuoteConversionDialog } from "./quote-conversion-dialog";
import { getQuoteByIdAction } from "@/app/actions/quote.actions";
import { generateQuotePDF } from "@/lib/utils/pdf-generator";
import { Plus, FileDown } from "lucide-react";
import { useRouter } from "next/navigation";

interface Quote {
  id: number;
  vendedorNombre: string | null;
  total: number;
  estado: string;
  convertidoAVentaId: number | null;
  fecha: Date;
  cliente: { nombre: string } | null;
}

interface QuotesTableProps {
  quotes: Quote[];
  customers: Array<{ id: number; nombre: string }>;
  products: Array<{
    id: number;
    nombre: string;
    precio: number;
  }>;
  canCreate: boolean;
  canConvert: boolean;
}

export function QuotesTable({
  quotes: initialQuotes,
  customers,
  products,
  canCreate,
  canConvert,
}: QuotesTableProps) {
  const router = useRouter();
  const [quotes, setQuotes] = useState(initialQuotes);
  const [formOpen, setFormOpen] = useState(false);
  const [generatingPDF, setGeneratingPDF] = useState<number | null>(null);
  const [convertingQuoteId, setConvertingQuoteId] = useState<number | null>(null);
  const [createdSaleId, setCreatedSaleId] = useState<number | null>(null);

  useEffect(() => {
    setQuotes(initialQuotes);
  }, [initialQuotes]);

  const handleFormSuccess = () => {
    router.refresh();
  };

  const handleConversionSuccess = (quoteId: number, saleId: number) => {
    setQuotes((current) => current.map((quote) => quote.id === quoteId
      ? { ...quote, estado: "CONVERTIDO", convertidoAVentaId: saleId }
      : quote));
    setConvertingQuoteId(null);
    setCreatedSaleId(saleId);
    router.refresh();
  };

  const handleDownloadPDF = async (quoteId: number) => {
    setGeneratingPDF(quoteId);
    try {
      const result = await getQuoteByIdAction(quoteId.toString());
      if (result.success && result.data) {
        generateQuotePDF(result.data);
      } else {
        alert("Error al obtener los datos del presupuesto");
      }
    } catch (error) {
      alert("Error al generar el PDF");
    } finally {
      setGeneratingPDF(null);
    }
  };

  return (
    <>
      <div className="mb-4 flex justify-between items-center">
        <h1 className="text-2xl font-bold">Presupuestos</h1>
        {canCreate && (
          <Button onClick={() => setFormOpen(true)}>
            <Plus className="w-4 h-4 mr-2" />
            Nuevo Presupuesto
          </Button>
        )}
      </div>

      {createdSaleId !== null && (
        <p role="status" className="mb-4 text-green-700">Venta #{createdSaleId} creada correctamente.</p>
      )}
      <div className="overflow-x-auto bg-white rounded-lg shadow">
        <table className="min-w-full border-collapse">
          <thead>
            <tr className="bg-gray-100 border-b">
              <th className="border border-gray-300 px-4 py-2 text-left">ID</th>
              <th className="border border-gray-300 px-4 py-2 text-left">Fecha</th>
              <th className="border border-gray-300 px-4 py-2 text-left">Cliente</th>
              <th className="border border-gray-300 px-4 py-2 text-left">Vendedor</th>
              <th className="border border-gray-300 px-4 py-2 text-left">Estado</th>
              <th className="border border-gray-300 px-4 py-2 text-left">Total</th>
              <th className="border border-gray-300 px-4 py-2 text-left">Acciones</th>
            </tr>
          </thead>
          <tbody>
            {quotes.length === 0 ? (
              <tr>
                <td
                  colSpan={7}
                  className="border border-gray-300 px-4 py-8 text-center text-gray-500"
                >
                  No hay presupuestos registrados
                </td>
              </tr>
            ) : (
              quotes.map((quote) => (
                <tr key={quote.id} className="hover:bg-gray-50">
                  <td className="border border-gray-300 px-4 py-2">#{quote.id}</td>
                  <td className="border border-gray-300 px-4 py-2">
                    {new Date(quote.fecha).toLocaleDateString("es-AR", {
                      year: "numeric",
                      month: "2-digit",
                      day: "2-digit",
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </td>
                  <td className="border border-gray-300 px-4 py-2">
                    {quote.cliente?.nombre ?? "Cliente no disponible"}
                  </td>
                  <td className="border border-gray-300 px-4 py-2">
                    {quote.vendedorNombre}
                  </td>
                  <td className="border border-gray-300 px-4 py-2">
                    {quote.estado}
                    {quote.convertidoAVentaId !== null && <div>Venta #{quote.convertidoAVentaId}</div>}
                  </td>
                  <td className="border border-gray-300 px-4 py-2 font-semibold">
                    ${quote.total.toFixed(2)}
                  </td>
                  <td className="border border-gray-300 px-4 py-2">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => handleDownloadPDF(quote.id)}
                      disabled={generatingPDF === quote.id}
                    >
                      <FileDown className="w-4 h-4 mr-2" />
                      {generatingPDF === quote.id ? "Generando..." : "PDF"}
                    </Button>
                    {canConvert && quote.convertidoAVentaId === null &&
                      (quote.estado === "PENDIENTE" || quote.estado === "APROBADO") && (
                      <Button
                        className="ml-2"
                        size="sm"
                        onClick={() => setConvertingQuoteId(quote.id)}
                      >
                        Convertir en venta
                      </Button>
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {canConvert && convertingQuoteId !== null && (
        <QuoteConversionDialog
          key={convertingQuoteId}
          quoteId={convertingQuoteId}
          onClose={() => setConvertingQuoteId(null)}
          onSuccess={(saleId) => handleConversionSuccess(convertingQuoteId, saleId)}
        />
      )}
      {canCreate && (
        <QuoteForm
          open={formOpen}
          onOpenChange={setFormOpen}
          customers={customers}
          products={products}
          onSuccess={handleFormSuccess}
        />
      )}
    </>
  );
}

