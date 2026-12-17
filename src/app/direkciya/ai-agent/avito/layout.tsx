import { AiSalesAvitoShell } from "@/components/ai-sales/ai-sales-avito-shell";

export default function AiSalesAvitoLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <AiSalesAvitoShell>{children}</AiSalesAvitoShell>;
}
