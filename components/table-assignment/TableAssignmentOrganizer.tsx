"use client";

import { useCallback, useEffect, useState, useRef } from "react";
import JSZip from "jszip";
import QRCode from "qrcode";
import { useRouter } from "next/navigation";
import { supabase } from "@/lib/supabase";

type Table = { id: string; label: string; capacity: number | null; sort_order: number; guest_count: number };
type Guest = { id: string; name: string; family_group: string; phone: string; table_id: string | null };

type EventData = {
  event: { id: string; title: string; event_date: string | null; public_slug: string; active: boolean };
  tables: Table[];
  guests: Guest[];
};

function message(error: unknown) {
  return error instanceof Error ? error.message : "Ocurrió un error. Inténtalo de nuevo.";
}

function parseCsv(source: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;

  for (let i = 0; i < source.length; i++) {
    const char = source[i];

    if (quoted) {
      if (char === '"' && source[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (char === '"') {
        quoted = false;
      } else {
        cell += char;
      }
      continue;
    }

    if (char === '"' && cell.length === 0) {
      quoted = true;
    } else if (char === ",") {
      row.push(cell.trim());
      cell = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && source[i + 1] === "\n") i++;
      row.push(cell.trim());
      cell = "";
      if (row.some(value => value.length > 0)) rows.push(row);
      row = [];
    } else {
      cell += char;
    }
  }

  if (quoted) throw new Error("El CSV contiene comillas sin cerrar.");
  row.push(cell.trim());
  if (row.some(value => value.length > 0)) rows.push(row);
  return rows;
}

export default function TableAssignmentOrganizer({ eventId }: { eventId?: string }) {
  const router = useRouter();
  const [title, setTitle] = useState("");
  const [date, setDate] = useState("");
  const [data, setData] = useState<EventData | null>(null);
  const [tableLabel, setTableLabel] = useState("");
  const [capacity, setCapacity] = useState("");
  const [guestName, setGuestName] = useState("");
  const [family, setFamily] = useState("");
  const [phone, setPhone] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [targetTable, setTargetTable] = useState("");
  const [filter, setFilter] = useState("");
  const [importing, setImporting] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [qrDataUrl, setQrDataUrl] = useState("");

  const organizerRpc = useCallback(async (action: string, params: Record<string, unknown> = {}) => {
    const response = await fetch("/api/asignacion/rpc", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ eventId, action, params }) });
    const result = await response.json();
    if (!response.ok) return { data: null, error: new Error(result.error || "No se pudo completar la operación.") };
    return { data: result.data, error: null };
  }, [eventId]);

  const load = useCallback(async () => {
    if (!eventId) return;
    const result = await organizerRpc("get_event");
    if (result.error) throw result.error;
    setData(result.data as EventData);
  }, [eventId, organizerRpc]);

  useEffect(() => {
    if (eventId) void load().catch((e) => setNotice(message(e)));
  }, [eventId, load]);

  async function createEvent(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setNotice("");
    const { data: result, error } = await supabase.rpc("ta_create_event", {
      p_title: title, p_event_date: date || null,
    });
    setBusy(false);
    if (error) return setNotice(message(error));
    const session = await fetch("/api/asignacion/session", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ eventId: result.event_id, token: result.organizer_token }) });
    const sessionResult = await session.json();
    if (!session.ok) return setNotice(sessionResult.error || "No se pudo iniciar la sesión del organizador.");
    router.push(`/asignacion/organizar?event=${result.event_id}`);
    router.refresh();
  }

  async function addTable(e: React.FormEvent) {
    e.preventDefault();
    if (!eventId) return;
    setBusy(true); setNotice("");
    const { error } = await organizerRpc("save_table", {
      p_label: tableLabel,
      p_capacity: capacity ? Number(capacity) : null, p_sort_order: (data?.tables.length ?? 0) + 1,
    });
    setBusy(false);
    if (error) return setNotice(message(error));
    setTableLabel(""); setCapacity(""); await load();
  }

  async function addGuest(e: React.FormEvent) {
    e.preventDefault();
    if (!eventId) return;
    setBusy(true); setNotice("");
    const { error } = await organizerRpc("save_guest", {
      p_name: guestName,
      p_family_group: family, p_phone: phone,
    });
    setBusy(false);
    if (error) return setNotice(message(error));
    setGuestName(""); setFamily(""); setPhone(""); await load();
  }

  async function assign() {
    if (!eventId || selected.length === 0) return;
    setBusy(true); setNotice("");
    const { data: result, error } = await organizerRpc("assign_guests", {
      p_guest_ids: selected,
      p_table_id: targetTable || null,
    });
    setBusy(false);
    if (error) return setNotice(message(error));
    setSelected([]);
    await load();
    if (result?.over_capacity) setNotice(`Listo. La mesa tiene ${result.guest_count} invitados y su capacidad configurada es ${result.capacity}. Puedes mantener esa asignación o mover invitados.`);
    else setNotice(`Asignación actualizada: ${result.updated} invitado(s).`);
  }


  async function importFile(file: File) {
    if (!eventId) return;
    setImporting(true); setNotice("");
    try {
      let rows: string[][];
      if (/\.csv$/i.test(file.name) || file.type === "text/csv") {
        const text = (await file.text()).replace(/^\uFEFF/, "");
        rows = parseCsv(text);
      } else {
        const zip = await JSZip.loadAsync(await file.arrayBuffer());
        const workbook = await zip.file("xl/workbook.xml")?.async("text");
        const rels = await zip.file("xl/_rels/workbook.xml.rels")?.async("text");
        if (!workbook || !rels) throw new Error("Guarda el archivo como .xlsx o .csv.");
        const parser = new DOMParser();
        const wb = parser.parseFromString(workbook, "application/xml");
        const relationships = parser.parseFromString(rels, "application/xml");
        const relId = wb.getElementsByTagName("sheet")[0]?.getAttribute("r:id");
        const rel = Array.from(relationships.getElementsByTagName("Relationship")).find(x => x.getAttribute("Id") === relId);
        const target = rel?.getAttribute("Target");
        if (!target) throw new Error("No encontré una hoja válida en el Excel.");
        const path = target.startsWith("/") ? target.slice(1) : "xl/" + target.replace(/^\.\//, "");
        const sheetXml = await zip.file(path)?.async("text");
        if (!sheetXml) throw new Error("No pude leer la primera hoja.");
        const sheet = parser.parseFromString(sheetXml, "application/xml");
        const sharedXml = await zip.file("xl/sharedStrings.xml")?.async("text");
        const shared = sharedXml ? Array.from(parser.parseFromString(sharedXml, "application/xml").getElementsByTagName("si")).map(si => Array.from(si.getElementsByTagName("t")).map(t => t.textContent ?? "").join("")) : [];
        rows = Array.from(sheet.getElementsByTagName("row")).map(row => {
          const values: string[] = [];
          for (const cell of Array.from(row.getElementsByTagName("c"))) {
            const ref = (cell.getAttribute("r") ?? "").match(/^([A-Z]+)/); if (!ref) continue;
            let col = 0; for (const ch of ref[1]) col = col * 26 + ch.charCodeAt(0) - 64; col--;
            const value = cell.getElementsByTagName("v")[0]?.textContent ?? "";
            const inline = Array.from(cell.getElementsByTagName("t")).map(t=>t.textContent ?? "").join("");
            values[col] = cell.getAttribute("t")==="s" ? (shared[Number(value)] ?? "") : (cell.getAttribute("t")==="inlineStr" ? inline : value);
          }
          return values.map(v=>v ?? "");
        }).filter(row=>row.some(Boolean));
      }
      const normalize = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().trim();
      const headers = (rows[0] ?? []).map(normalize);
      const hasHeader = headers.some(h=>["nombre","nombre completo","invitado","name","guest"].includes(h));
      const find = (keys: string[], fallback: number) => { const i=headers.findIndex(h=>keys.includes(h)); return i<0?fallback:i; };
      const ni=find(["nombre","nombre completo","invitado","name","guest"],0);
      const gi=find(["familia","grupo","grupo familiar","family","family group"],1);
      const pi=find(["telefono","celular","whatsapp","phone","mobile"],2);
      const list=rows.slice(hasHeader?1:0).map(row=>({name:(row[ni]??"").trim(),family_group:(row[gi]??"").trim(),phone:(row[pi]??"").trim()})).filter(g=>g.name);
      if (!list.length) throw new Error("No encontré nombres en el archivo.");
      if (list.length>500) throw new Error("Importa máximo 500 invitados por archivo.");
      const {data:count,error}=await organizerRpc("import_guests",{p_guests:list});
      if(error) throw error;
      await load();
      setNotice(`Se importaron ${count} invitados correctamente.`);
    } catch(e) { setNotice(message(e)); }
    finally { setImporting(false); if(fileRef.current) fileRef.current.value=""; }
  }

  async function removeGuest(id: string) {
    if (!eventId || !confirm("¿Eliminar este invitado?")) return;
    const { error } = await organizerRpc("delete_guest", {
      p_guest_id: id,
    });
    if (error) return setNotice(message(error));
    await load();
  }

  const filteredGuests = (data?.guests ?? []).filter((g) =>
    [g.name, g.family_group].join(" ").toLowerCase().includes(filter.toLowerCase())
  );
  const unassigned = (data?.guests ?? []).filter((g) => !g.table_id).length;
  const [publicUrl, setPublicUrl] = useState("");
  useEffect(() => { if (data && typeof window !== "undefined") setPublicUrl(`${window.location.origin}/asignacion/${data.event.public_slug}`); }, [data]);

  useEffect(() => {
    if (!publicUrl) { setQrDataUrl(""); return; }
    let cancelled = false;
    void QRCode.toDataURL(publicUrl, {
      width: 360, margin: 2, errorCorrectionLevel: "H",
      color: { dark: "#332B27", light: "#FFFFFF" },
    }).then(url => { if (!cancelled) setQrDataUrl(url); })
      .catch(() => { if (!cancelled) setQrDataUrl(""); });
    return () => { cancelled = true; };
  }, [publicUrl]);

  if (!eventId) {
    return <form onSubmit={createEvent} className="mx-auto max-w-xl space-y-5 rounded-3xl border border-[#E9E1D5] bg-white p-6 shadow-sm sm:p-8">
      <div><p className="text-xs font-semibold uppercase tracking-[.2em] text-[#A88249]">Melissarte · Asignación de mesas</p><h1 className="mt-2 text-2xl font-semibold text-[#332B27]">Configura tu evento</h1><p className="mt-2 text-sm text-[#7D7467]">Crea el espacio para organizar tus mesas e invitados.</p></div>
      <label className="block text-sm font-medium text-[#51473D]">Nombre del evento<input required maxLength={140} value={title} onChange={e=>setTitle(e.target.value)} placeholder="Boda de Ana y Luis" className="mt-2 w-full rounded-xl border border-[#DED5C9] px-4 py-3 outline-none focus:border-[#A88249]" /></label>
      <label className="block text-sm font-medium text-[#51473D]">Fecha del evento (opcional)<input type="date" value={date} onChange={e=>setDate(e.target.value)} className="mt-2 w-full rounded-xl border border-[#DED5C9] px-4 py-3" /></label>
      {notice && <p role="alert" className="text-sm text-red-700">{notice}</p>}
      <button disabled={busy} className="w-full rounded-full bg-[#A88249] px-5 py-3 font-semibold text-white disabled:opacity-50">{busy ? "Creando..." : "Crear evento"}</button>
    </form>;
  }

  if (!data) return <div className="rounded-2xl bg-white p-8 text-center text-sm text-[#7D7467]">{notice || "Cargando evento..."}</div>;

  return <div className="space-y-6">
    <header className="rounded-3xl border border-[#E9E1D5] bg-white p-6 shadow-sm">
      <p className="text-xs font-semibold uppercase tracking-[.2em] text-[#A88249]">Panel del organizador</p>
      <h1 className="mt-2 text-2xl font-semibold text-[#332B27]">{data.event.title}</h1>
      <p className="mt-1 text-sm text-[#7D7467]">{data.event.event_date ? new Date(data.event.event_date + "T12:00:00").toLocaleDateString("es-MX", {dateStyle:"long"}) : "Fecha por definir"}</p>
      <div className="mt-4 flex flex-wrap gap-3 text-sm"><span className="rounded-full bg-[#F5F0E8] px-3 py-2">{data.guests.length} invitados</span><span className="rounded-full bg-[#F5F0E8] px-3 py-2">{data.tables.length} mesas</span><span className="rounded-full bg-[#F5F0E8] px-3 py-2">{unassigned} sin asignar</span></div>
      <div className="mt-4 flex flex-wrap items-center gap-4 rounded-xl bg-[#F8F5F0] p-3"><div className="min-w-0 flex-1"><p className="text-xs text-[#7D7467]">Enlace público para compartir o imprimir en tu letrero</p><div className="mt-1 break-all text-sm text-[#51473D]">{publicUrl}</div><button onClick={()=>navigator.clipboard.writeText(publicUrl)} className="mt-2 text-sm font-semibold text-[#98733D]">Copiar enlace</button></div>{qrDataUrl && <div className="shrink-0 rounded-lg bg-white p-2"><img src={qrDataUrl} alt="Código QR para consultar la asignación de mesas" className="h-28 w-28" /><a href={qrDataUrl} download={`QR-${data.event.title.replace(/[^a-z0-9]+/gi,"-")}.png`} className="mt-1 block text-center text-xs font-semibold text-[#98733D]">Descargar QR</a></div>}</div>
    </header>

    {notice && <p role="status" className="rounded-xl bg-[#F8F5F0] p-3 text-sm text-[#51473D]">{notice}</p>}

    <section className="grid gap-6 lg:grid-cols-2">
      <form onSubmit={addTable} className="rounded-2xl border border-[#E9E1D5] bg-white p-5">
        <h2 className="text-lg font-semibold text-[#332B27]">Mesas</h2>
        <div className="mt-4 grid grid-cols-[1fr_110px] gap-2"><input required value={tableLabel} onChange={e=>setTableLabel(e.target.value)} placeholder="Mesa 1" className="min-w-0 rounded-xl border border-[#DED5C9] px-3 py-3 text-sm" /><input type="number" min="1" max="500" value={capacity} onChange={e=>setCapacity(e.target.value)} placeholder="Capacidad" className="w-full rounded-xl border border-[#DED5C9] px-3 py-3 text-sm" /></div>
        <button disabled={busy} className="mt-3 rounded-full border border-[#A88249] px-4 py-2 text-sm font-semibold text-[#98733D]">Agregar mesa</button>
        <div className="mt-4 space-y-2">{data.tables.map(t=><div key={t.id} className="flex items-center justify-between rounded-xl bg-[#F8F5F0] px-3 py-3 text-sm"><span className="font-medium text-[#51473D]">{t.label}</span><span className="text-[#7D7467]">{t.guest_count} invitados{t.capacity ? ` / ${t.capacity}` : ""}</span></div>)}</div>
      </form>

      <form onSubmit={addGuest} className="rounded-2xl border border-[#E9E1D5] bg-white p-5">
        <h2 className="text-lg font-semibold text-[#332B27]">Agregar invitado</h2>
        <div className="mt-4 space-y-2"><input required value={guestName} onChange={e=>setGuestName(e.target.value)} placeholder="Nombre completo" className="w-full rounded-xl border border-[#DED5C9] px-3 py-3 text-sm" /><input value={family} onChange={e=>setFamily(e.target.value)} placeholder="Familia o grupo (opcional)" className="w-full rounded-xl border border-[#DED5C9] px-3 py-3 text-sm" /><input value={phone} onChange={e=>setPhone(e.target.value)} placeholder="Teléfono (opcional)" className="w-full rounded-xl border border-[#DED5C9] px-3 py-3 text-sm" /></div>
        <button disabled={busy} className="mt-3 rounded-full bg-[#A88249] px-4 py-2 text-sm font-semibold text-white">Agregar invitado</button>
      </form>
    </section>

    <section className="rounded-2xl border border-[#E9E1D5] bg-white p-5">
      <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="text-lg font-semibold text-[#332B27]">Invitados y asignaciones</h2><p className="mt-1 text-sm text-[#7D7467]">Selecciona personas de cualquier familia para asignarlas juntas.</p></div><input value={filter} onChange={e=>setFilter(e.target.value)} placeholder="Buscar invitado o familia" className="w-full rounded-xl border border-[#DED5C9] px-3 py-2 text-sm sm:w-64" /></div>
      <div className="mt-4 flex flex-wrap gap-2"><select value={targetTable} onChange={e=>setTargetTable(e.target.value)} className="min-w-0 flex-1 rounded-xl border border-[#DED5C9] px-3 py-2 text-sm"><option value="">Quitar asignación</option>{data.tables.map(t=><option key={t.id} value={t.id}>{t.label}</option>)}</select><button onClick={assign} disabled={busy || !selected.length} className="rounded-full bg-[#A88249] px-4 py-2 text-sm font-semibold text-white disabled:opacity-40">Asignar seleccionados ({selected.length})</button></div>
      <div className="mt-4 mb-3 flex flex-wrap items-center gap-3"><label className="cursor-pointer rounded-full border border-[#A88249] px-4 py-2 text-sm font-semibold text-[#98733D]">{importing ? "Importando..." : "Importar Excel o CSV"}<input ref={fileRef} type="file" accept=".xlsx,.csv" className="hidden" disabled={importing} onChange={e=>{const f=e.target.files?.[0];if(f)void importFile(f);}} /></label><span className="text-xs text-[#8B8175]">Columnas: Nombre, Familia y Teléfono (opcional). Máximo 500 filas.</span></div><div className="mt-4 divide-y divide-[#EEE8DF]">{filteredGuests.map(g=><label key={g.id} className="flex items-center gap-3 py-3 text-sm"><input type="checkbox" checked={selected.includes(g.id)} onChange={e=>setSelected(old=>e.target.checked?[...old,g.id]:old.filter(id=>id!==g.id))} className="h-4 w-4 accent-[#A88249]" /><span className="min-w-0 flex-1"><span className="block font-medium text-[#51473D]">{g.name}</span><span className="text-xs text-[#8B8175]">{g.family_group || "Sin grupo"}</span></span><span className="text-right text-xs text-[#7D7467]">{data.tables.find(t=>t.id===g.table_id)?.label ?? "Sin asignar"}</span><button type="button" onClick={e=>{e.preventDefault();void removeGuest(g.id)}} className="ml-1 text-xs text-red-600">Eliminar</button></label>)}</div>
      {filteredGuests.length===0 && <p className="py-8 text-center text-sm text-[#8B8175]">No hay invitados con ese criterio.</p>}
    </section>
  </div>;
}
