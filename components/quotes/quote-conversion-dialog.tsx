"use client";

import { useEffect, useState, type FormEvent } from "react";
import { PaymentMethod } from "@prisma/client";
import { convertQuoteToSaleAction, getQuoteByIdAction } from "@/app/actions/quote.actions";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";

type QuoteDetail = NonNullable<Awaited<ReturnType<typeof getQuoteByIdAction>>["data"]>;

const paymentLabels: Record<PaymentMethod, string> = {
  EFECTIVO: "Efectivo",
  TARJETA: "Tarjeta",
  TRANSFERENCIA: "Transferencia",
};

export function QuoteConversionDialog({ quoteId, onClose, onSuccess }: {
  quoteId: number;
  onClose: () => void;
  onSuccess: (saleId: number) => void;
}) {
  const [quote, setQuote] = useState<QuoteDetail>();
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod | "">("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    getQuoteByIdAction(String(quoteId)).then((result) => {
      if (cancelled) return;
      if (result.success && result.data) setQuote(result.data);
      else setError(result.error ?? "No se pudo cargar el presupuesto");
    }).catch(() => {
      if (!cancelled) setError("No se pudo cargar el presupuesto");
    });
    return () => { cancelled = true; };
  }, [quoteId]);

  async function confirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!quote || !paymentMethod || saving) return;
    setSaving(true);
    setError("");
    try {
      const result = await convertQuoteToSaleAction(quoteId, paymentMethod);
      if (result.success) onSuccess(result.saleId);
      else setError(result.error);
    } catch {
      setError("No se pudo confirmar la conversión. Revisá el estado del presupuesto antes de reintentar.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !saving) onClose(); }}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Convertir presupuesto #{quoteId} en venta</DialogTitle>
        </DialogHeader>
        <form className="space-y-4" onSubmit={confirm}>
          {!quote && !error && <p role="status">Cargando presupuesto…</p>}
          {error && <p role="alert" className="text-red-700">{error}</p>}
          {quote && (
            <>
              <p>Cliente: {quote.cliente.nombre}</p>
              <ul className="divide-y">
                {quote.items.map((item, index) => (
                  <li className="flex justify-between gap-4 py-2" key={index}>
                    <span>{item.productoNombre ?? "Producto no disponible"} × {item.cantidad}</span>
                    <span>${item.subtotal.toFixed(2)}</span>
                  </li>
                ))}
              </ul>
              <p className="font-semibold">Total: ${quote.total.toFixed(2)}</p>
              <Label htmlFor="quote-payment-method">Medio de pago</Label>
              <select
                id="quote-payment-method"
                className="w-full rounded-md border p-2"
                required
                disabled={saving}
                value={paymentMethod}
                onChange={(event) => setPaymentMethod(event.target.value as PaymentMethod | "")}
              >
                <option value="">Seleccioná un medio de pago</option>
                {Object.values(PaymentMethod).map((method) => (
                  <option key={method} value={method}>{paymentLabels[method]}</option>
                ))}
              </select>
            </>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={saving} onClick={onClose}>Cancelar</Button>
            <Button type="submit" disabled={!quote || !paymentMethod || saving}>
              {saving ? "Convirtiendo…" : "Confirmar venta"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
