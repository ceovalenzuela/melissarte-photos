import { notFound } from "next/navigation";
import { supabase } from "@/lib/supabase";
import PublicTableLookup from "@/components/table-assignment/PublicTableLookup";

export const dynamic = "force-dynamic";

export default async function TableAssignmentPublicPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { data, error } = await supabase.rpc("ta_get_public_event_title", { p_public_slug: slug });
  if (error || !data) notFound();
  return <PublicTableLookup slug={slug} eventTitle={data.title} />;
}
