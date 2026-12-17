import { Badge } from "@/components/ui/badge";
import { integrationStatusLabel } from "@/lib/ai-sales/labels";
import type { IntegrationStatus } from "@/lib/ai-sales/types";
import { cn } from "@/lib/utils";

const styles: Record<IntegrationStatus, string> = {
  not_connected: "border-border bg-muted/60 text-muted-foreground",
  connected: "border-emerald-500/30 bg-emerald-500/10 text-emerald-800",
  error: "border-destructive/30 bg-destructive/10 text-destructive",
};

export function IntegrationStatusBadge({
  status,
}: {
  status: IntegrationStatus;
}) {
  return (
    <Badge
      variant="outline"
      className={cn("rounded-full font-medium", styles[status])}
    >
      {integrationStatusLabel[status]}
    </Badge>
  );
}
