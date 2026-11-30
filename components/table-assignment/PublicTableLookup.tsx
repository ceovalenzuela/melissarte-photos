"use client";

import { useState } from "react";
import { supabase } from "@/lib/supabase";

type Result = { status: "assigned" | "unassigned" | "not_found" | "ambiguous"; guest_name?: string; table_label?: string };

export default function PublicTableLookup({ slug, eventTitle }: { slug: string; eventTitle: string }) {
  const [name, setName] = useState("");
  const [result, setResult] = useState<Result | null>(null);
  const [busy, setBusy] = useState(false);

  async function search(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setResult(null);
    const { data, error } = await supabase.rpc("ta_lookup_guest", {
      p_public_slug: slug, p_guest_name: name.trim(),
    });
    setBusy(false);
    if (error) return setResult({status:"not_found"});
    setResult(data as Result);
  }

  return <main className="min-h-screen bg-[#FBF9F5] px-4 py-12">
    <section className="mx-auto max-w-md rounded-3xl border border-[#E9E1D5] bg-white p-7 text-center shadow-sm sm:p-9">
      <p className="text-xs font-semibold uppercase tracking-[.2em] text-[#A88249]">Asignación de mesas</p>
      <h1 className="mt-3 text-2xl font-semibold text-[#332B27]">{eventTitle}</h1>
      <p className="mt-3 text-sm leading-6 text-[#7D7467]">Escribe tu nombre tal como aparece en tu invitación para consultar tu mesa.</p>
      <form onSubmit={search} className="mt-6 space-y-3"><input required maxLength={140} value={name} onChange={e=>setName(e.target.value)} placeholder="Tu nombre completo" className="w-full rounded-xl border border-[#DED5C9] px-4 py-3 text-center outline-none focus:border-[#A88249]" /><button disabled={busy} className="w-full rounded-full bg-[#A88249] px-5 py-3 font-semibold text-white disabled:opacity-50">{busy ? "Buscando..." : "Consultar mi mesa"}</button></form>
      {result && <div aria-live="polite" className="mt-6 rounded-2xl bg-[#F8F5F0] p-5">
        {result.status==="assigned" && <><p className="text-sm text-[#7D7467]">Hola, {result.guest_name}</p><p className="mt-1 text-sm text-[#51473D]">Tu mesa es</p><p className="mt-2 text-3xl font-semibold text-[#98733D]">{result.table_label}</p></>}
        {result.status==="unassigned" && <p className="text-sm text-[#51473D]">Encontramos tu registro, pero tu mesa aún no ha sido asignada. Consulta nuevamente más tarde.</p>}
        {result.status==="not_found" && <p className="text-sm text-[#51473D]">No encontramos una coincidencia. Revisa cómo escribiste tu nombre o contacta al organizador.</p>}
        {result.status==="ambiguous" && <p className="text-sm text-[#51473D]">Hay más de una persona con ese nombre. Contacta al organizador para confirmar tu asignación.</p>}
      </div>}
      <p className="mt-7 text-xs text-[#A39A8E]">Melissarte · Tu evento, cada detalle en su lugar</p>
    </section>
  </main>;
}
