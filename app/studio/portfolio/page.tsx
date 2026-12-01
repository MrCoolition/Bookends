import { SharedWorkspace } from "@/components/shared-workspace";

export default async function PortfolioPage({ searchParams }: {
  searchParams: Promise<{ focus?: string | string[] }>;
}) {
  const { focus } = await searchParams;
  return <SharedWorkspace view="portfolio" focus={typeof focus === "string" ? focus : undefined} />;
}
