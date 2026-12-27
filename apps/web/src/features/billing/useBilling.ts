import { type Billing, billingSchema } from "@forge/shared";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { useApi } from "../../app/services.ts";
import { keys } from "../../lib/query-keys.ts";

/** The user's plan and what they have used today. Asked for again after every message. */
export function useBilling(): UseQueryResult<Billing> {
  const api = useApi();
  return useQuery({
    queryKey: keys.billing,
    queryFn: ({ signal }) => api.json("/api/billing", billingSchema, { signal }),
  });
}
