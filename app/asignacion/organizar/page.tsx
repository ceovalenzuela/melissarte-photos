"use client";

import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import TableAssignmentOrganizer from "@/components/table-assignment/TableAssignmentOrganizer";

function OrganizerContent() {
  const params = useSearchParams();
  return <main className="min-h-screen bg-[#FBF9F5] px-4 py-10"><div className="mx-auto max-w-5xl"><TableAssignmentOrganizer eventId={params.get("event") ?? undefined} token={params.get("token") ?? undefined} /></div></main>;
}

export default function TableAssignmentOrganizerPage() {
  return <Suspense fallback={<div className="p-8 text-center">Cargando...</div>}><OrganizerContent /></Suspense>;
}
