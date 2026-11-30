"use client"; import {Suspense} from "react"; import {useSearchParams} from "next/navigation"; import TableAssignmentOrganizer from "@/components/table-assignment/TableAssignmentOrganizer";
function Content(){const p=useSearchParams();return <main className="min-h-screen bg-[#FBF9F5] px-4 py-10"><div className="mx-auto max-w-5xl"><TableAssignmentOrganizer eventId={p.get("event")??undefined}/></div></main>}
export default function Page(){return <Suspense fallback={<div className="p-8 text-center">Cargando...</div>}><Content/></Suspense>}
