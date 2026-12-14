import { NextRequest, NextResponse } from "next/server";
import { getTenantSupabaseFromAuth } from "@/lib/supabase/tenant-api";
import { membreteA4 } from "@/lib/documentos/membrete";

/**
 * GET /api/clientes/[id]/estado-cuenta/detalle?ids=<cxc1>,<cxc2>&auto=1
 * Documento A4 imprimible con el detalle de productos de las ventas pendientes elegidas.
 * Solo lectura: no modifica ventas, saldos ni cobros. NO fiscal.
 */
function esc(v: unknown): string {
  return String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
function fmtGs(n: unknown) {
  return "Gs. " + (Math.round(Number(n) || 0)).toLocaleString("es-PY");
}
function fmtCant(n: unknown) {
  return (Math.round((Number(n) || 0) * 1000) / 1000).toLocaleString("es-PY");
}
function fmtFecha(iso: unknown): string {
  if (!iso) return "—";
  const s = String(iso).slice(0, 10);
  const [y, m, d] = s.split("-");
  return d && m && y ? `${d}/${m}/${y}` : s;
}

export async function GET(request: NextRequest, ctxParams: { params: Promise<{ id: string }> }) {
  const { id } = await ctxParams.params;
  const url = new URL(request.url);
  const auto = url.searchParams.get("auto") === "1";
  const ids = (url.searchParams.get("ids") ?? "").split(",").map((x) => x.trim()).filter(Boolean).slice(0, 200);
  const ctx = await getTenantSupabaseFromAuth(request);
  if (!ctx) return new NextResponse("No autorizado", { status: 401 });
  const empresaId = ctx.auth.empresa_id;
  if (ids.length === 0) return new NextResponse("No se eligió ninguna venta", { status: 400 });
  const hoy = new Date().toISOString().slice(0, 10);

  const cq = await ctx.supabase
    .from("clientes")
    .select("id, empresa, nombre_contacto, nombre, ruc, documento")
    .eq("empresa_id", empresaId).eq("id", id).maybeSingle();
  if (cq.error || !cq.data) return new NextResponse("Cliente no encontrado", { status: 404 });
  const c = cq.data as Record<string, unknown>;
  const s = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  const clienteNombre = s(c.empresa) || s(c.nombre_contacto) || s(c.nombre) || "Cliente";
  const clienteRuc = s(c.ruc) || s(c.documento) || null;

  const cxcQ = await ctx.supabase
    .from("cuentas_por_cobrar")
    .select("id, venta_id, numero_venta, fecha_emision, total, saldo, estado")
    .eq("empresa_id", empresaId).eq("cliente_id", id).in("id", ids)
    .order("fecha_emision", { ascending: true });
  const cuentas = ((cxcQ.data ?? []) as Record<string, unknown>[]).filter((r) => r.estado === "pendiente" || r.estado === "parcial");
  if (cuentas.length === 0) return new NextResponse("No hay ventas pendientes para mostrar", { status: 404 });

  const ventaIds = cuentas.map((r) => r.venta_id).filter(Boolean) as string[];
  const itemsPorVenta = new Map<string, Record<string, unknown>[]>();
  if (ventaIds.length > 0) {
    const iq = await ctx.supabase
      .from("ventas_items")
      .select("venta_id, producto_nombre, sku, cantidad, precio_venta, total_linea, presentacion_nombre, created_at")
      .eq("empresa_id", empresaId).in("venta_id", ventaIds)
      .order("created_at", { ascending: true });
    for (const it of (iq.data ?? []) as Record<string, unknown>[]) {
      const k = String(it.venta_id);
      const arr = itemsPorVenta.get(k) ?? [];
      arr.push(it);
      itemsPorVenta.set(k, arr);
    }
  }

  let totalGeneral = 0;
  let saldoGeneral = 0;
  const bloques = cuentas.map((cx) => {
    const items = itemsPorVenta.get(String(cx.venta_id)) ?? [];
    const subtotal = items.length > 0
      ? items.reduce((a, it) => a + (Number(it.total_linea) || 0), 0)
      : Number(cx.total) || 0;
    totalGeneral += subtotal;
    saldoGeneral += Number(cx.saldo) || 0;
    const filas = items.map((it) => `
      <tr>
        <td>${esc(it.sku ?? "")}</td>
        <td>${esc(it.producto_nombre)}${it.presentacion_nombre ? ` <span class="pres">(${esc(it.presentacion_nombre)})</span>` : ""}</td>
        <td class="r">${fmtCant(it.cantidad)}</td>
        <td class="r">${fmtGs(it.precio_venta)}</td>
        <td class="r">${fmtGs(it.total_linea)}</td>
      </tr>`).join("") || `<tr><td colspan="5" style="text-align:center">Sin líneas cargadas</td></tr>`;
    return `
    <div class="venta">
      <h2 class="sec">Venta ${esc(cx.numero_venta ?? "—")} <span class="fec">· Emisión ${fmtFecha(cx.fecha_emision)}</span></h2>
      <table>
        <thead><tr><th>Código</th><th>Producto</th><th class="r">Cant.</th><th class="r">Precio</th><th class="r">Total</th></tr></thead>
        <tbody>${filas}</tbody>
      </table>
      <p class="sub">Subtotal venta ${esc(cx.numero_venta ?? "")}: ${fmtGs(subtotal)}</p>
    </div>`;
  }).join("");

  const html = `<!doctype html>
<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Detalle de ventas — ${esc(clienteNombre)}</title>
<style>
  *{box-sizing:border-box} html,body{margin:0;padding:0}
  body{font-family:-apple-system,"Segoe UI",Roboto,Arial,sans-serif;color:#1f2937;background:#f3f4f6}
  .page{width:210mm;min-height:297mm;margin:0 auto;background:#fff;padding:16mm 14mm}
  .head{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:3px solid #4FAEB2;padding-bottom:12px}
  .negocio{font-size:21px;font-weight:800} .meta{text-align:right;font-size:12px}
  .box{margin-top:14px;border:1px solid #e5e7eb;border-radius:8px;padding:10px 12px}
  table{width:100%;border-collapse:collapse;margin-top:8px;font-size:12px}
  thead th{background:#4FAEB2;color:#fff;text-align:left;padding:6px 8px;font-size:10px;text-transform:uppercase}
  thead th.r{text-align:right} tbody td{padding:6px 8px;border-bottom:1px solid #eef2f4} td.r{text-align:right}
  h2.sec{font-size:13px;margin:0} .fec{font-weight:400;color:#6b7280}
  .venta{margin-top:18px;page-break-inside:avoid}
  .pres{color:#6b7280;font-size:11px}
  .sub{margin:6px 0 0;text-align:right;font-size:12px;font-weight:700}
  .tot{margin-top:20px;text-align:right;font-size:16px;font-weight:800;border-top:2px solid #4FAEB2;padding-top:8px}
  .legal{margin-top:22px;padding-top:10px;border-top:1px dashed #d1d5db;font-size:10px;color:#6b7280;text-align:center}
  .toolbar{position:sticky;top:0;background:#111827;padding:10px;text-align:center}
  .toolbar button{background:#4FAEB2;color:#fff;border:0;padding:8px 16px;border-radius:6px;font-size:14px;cursor:pointer}
  @media print{ body{background:#fff}.toolbar{display:none} .page{width:auto;min-height:auto;margin:0;padding:10mm} @page{size:A4 portrait;margin:10mm} }
</style></head><body>
<div class="toolbar"><button onclick="window.print()">Imprimir / Guardar PDF</button></div>
<div class="page">
  ${membreteA4()}
  <div class="head">
    <div><div class="negocio">DETALLE DE VENTAS PENDIENTES</div></div>
    <div class="meta">Emitido: ${fmtFecha(hoy)}</div>
  </div>
  <div class="box">
    <p style="margin:2px 0;font-weight:600">${esc(clienteNombre)}</p>
    ${clienteRuc ? `<p style="margin:2px 0;font-size:12px">RUC/CI: ${esc(clienteRuc)}</p>` : ""}
    <p style="margin:2px 0;font-size:12px">${cuentas.length} venta(s) seleccionada(s)</p>
  </div>
  ${bloques}
  <p class="tot">TOTAL GENERAL: ${fmtGs(totalGeneral)}</p>
  ${saldoGeneral !== totalGeneral ? `<p class="sub">Saldo pendiente de las ventas seleccionadas: ${fmtGs(saldoGeneral)}</p>` : ""}
  <div class="legal">Detalle emitido para control interno/comercial. Documento no fiscal.</div>
</div>
<script>try{ if (${auto ? "true" : "false"}) window.print(); }catch(e){}</script>
</body></html>`;

  return new NextResponse(html, { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } });
}
