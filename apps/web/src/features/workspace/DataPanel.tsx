import {
  type AppEnvironmentName,
  type CollectionAccess,
  dataOverviewSchema,
  type DataRecord,
  dataRecordSchema,
  dataUserSchema,
} from "@forge/shared";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Database, RotateCw, Trash2, Users } from "lucide-react";
import { type ReactNode, useState } from "react";
import { useApi } from "../../app/services.ts";
import { Button } from "../../components/ui/Button.tsx";
import { Confirm } from "../../components/ui/Dialog.tsx";
import { LoadError, Loading, Notice } from "../../components/ui/Notice.tsx";
import { cn } from "../../lib/cn.ts";
import { messageOf } from "../../lib/http.ts";
import { keys } from "../../lib/query-keys.ts";

const PAGE = 50;
const ENVIRONMENTS: Record<AppEnvironmentName, string> = { PREVIEW: "Preview", LIVE: "Published" };
const ACCESS: Record<CollectionAccess, string> = {
  private: "Everybody sees only their own",
  shared: "Signed-in users see all, and change their own",
  team: "Signed-in users see and change all",
  public: "Everybody sees all, signed-in users add",
  inbox: "Everybody can add, only you see it",
};
const time = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

const show = (value: unknown) => (typeof value === "string" ? value : value === undefined ? "" : JSON.stringify(value));
const fieldsOf = ({ data }: DataRecord): Record<string, unknown> =>
  typeof data === "object" && data !== null ? (data as Record<string, unknown>) : { value: data };

function Table({ head, children }: { head: string[]; children: ReactNode }) {
  return (
    <div className="min-h-0 overflow-auto rounded-xl border border-line">
      <table className="w-full text-left text-[13px]">
        <thead className="sticky top-0 bg-well text-xs text-fg-3">
          <tr>
            {head.map((name) => <th key={name} className="px-3 py-2 font-medium whitespace-nowrap">{name}</th>)}
            <th className="w-10"><span className="sr-only">Actions</span></th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">{children}</tbody>
      </table>
    </div>
  );
}

const Cell = ({ children }: { children: string }) => (
  <td className="max-w-64 truncate px-3 py-2 text-fg-2" title={children}>{children}</td>
);

function DeleteCell({ label, onDelete }: { label: string; onDelete: () => void }) {
  return (
    <td className="px-1.5">
      <Button look="quiet" size="icon-sm" aria-label={label} onClick={onDelete}><Trash2 className="size-3.5" /></Button>
    </td>
  );
}

/** What the owner is about to delete, and how to ask. */
interface Removal {
  path: string;
  title: string;
  text: string;
}

function Records({ url, projectId, environment, collection, onRemove }: {
  url: string;
  projectId: string;
  environment: AppEnvironmentName;
  collection: string;
  onRemove: (removal: Removal) => void;
}) {
  const api = useApi();
  const records = useInfiniteQuery({
    queryKey: keys.dataRecords(projectId, environment, collection),
    queryFn: ({ pageParam, signal }) => {
      const params = new URLSearchParams({ environment, collection });
      if (pageParam !== undefined) params.set("before", pageParam);
      return api.json(`${url}/records?${params.toString()}`, dataRecordSchema.array(), { signal });
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => (page.length < PAGE ? undefined : page.at(-1)?.id),
  });
  if (records.isPending) return <Loading />;
  if (records.error) return <LoadError message={messageOf(records.error)} onRetry={() => { void records.refetch(); }} />;
  const rows = records.data.pages.flat();
  if (rows.length === 0) return <p className="p-6 text-center text-fg-3">Nothing here yet.</p>;
  const fields = [...new Set(rows.flatMap((row) => Object.keys(fieldsOf(row))))].slice(0, 12);
  return (
    <>
      <Table head={[...fields, "Added by", "Added"]}>
        {rows.map((row) => (
          <tr key={row.id}>
            {fields.map((name) => <Cell key={name}>{show(fieldsOf(row)[name])}</Cell>)}
            <Cell>{row.ownerEmail ?? "Not signed in"}</Cell>
            <Cell>{time.format(new Date(row.createdAt))}</Cell>
            <DeleteCell
              label="Delete this item"
              onDelete={() => { onRemove({ path: `/records/${encodeURIComponent(row.id)}`, title: "Delete this item?", text: "This cannot be undone." }); }}
            />
          </tr>
        ))}
      </Table>
      {records.hasNextPage && (
        <Button size="sm" className="self-center" disabled={records.isFetchingNextPage} onClick={() => { void records.fetchNextPage(); }}>Load more</Button>
      )}
    </>
  );
}

function AppUsers({ url, projectId, environment, onRemove }: {
  url: string;
  projectId: string;
  environment: AppEnvironmentName;
  onRemove: (removal: Removal) => void;
}) {
  const api = useApi();
  const users = useQuery({
    queryKey: keys.dataUsers(projectId, environment),
    queryFn: ({ signal }) => api.json(`${url}/users?${new URLSearchParams({ environment }).toString()}`, dataUserSchema.array(), { signal }),
  });
  if (users.isPending) return <Loading />;
  if (users.error) return <LoadError message={messageOf(users.error)} onRetry={() => { void users.refetch(); }} />;
  if (users.data.length === 0) return <p className="p-6 text-center text-fg-3">Nobody has signed up yet.</p>;
  return (
    <Table head={["Name", "Email", "Signed up"]}>
      {users.data.map(({ id, name, email, createdAt }) => (
        <tr key={id}>
          <Cell>{name}</Cell>
          <Cell>{email}</Cell>
          <Cell>{time.format(new Date(createdAt))}</Cell>
          <DeleteCell
            label={`Delete ${email}`}
            onDelete={() => { onRemove({ path: `/users/${encodeURIComponent(id)}`, title: `Delete ${email}?`, text: "Their account in this app and everything they added are deleted. This cannot be undone." }); }}
          />
        </tr>
      ))}
    </Table>
  );
}

const USERS = Symbol("users");

/** What people have entered in the app, for its owner. */
export function DataPanel({ projectId }: { projectId: string }) {
  const api = useApi();
  const queryClient = useQueryClient();
  const [environment, setEnvironment] = useState<AppEnvironmentName>("PREVIEW");
  const [chosen, setChosen] = useState<string | typeof USERS>();
  const [removal, setRemoval] = useState<Removal>();
  const url = `/api/projects/${projectId}/data`;
  const overview = useQuery({
    queryKey: keys.data(projectId, environment),
    queryFn: ({ signal }) => api.json(`${url}?${new URLSearchParams({ environment }).toString()}`, dataOverviewSchema, { signal }),
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey: keys.data(projectId, environment) });
  const remove = useMutation({
    mutationFn: ({ path }: Removal) => api.request(url + path, { method: "DELETE" }),
    onSuccess: async () => {
      setRemoval(undefined);
      await refresh();
    },
  });
  const ask = (next: Removal) => {
    remove.reset();
    setRemoval(next);
  };

  const { data } = overview;
  const collections = data?.collections ?? [];
  const collection = collections.find(({ name }) => name === chosen) ?? (chosen === USERS ? undefined : collections[0]);
  const isEmpty = data !== undefined && !data.isEnabled && collections.length === 0 && data.users === 0;
  const item = "flex h-8 w-full items-center justify-between gap-2 rounded-lg px-2.5 text-left text-fg-2 outline-none hover:bg-fg/[0.05] focus-visible:ring-2 focus-visible:ring-accent/50 aria-pressed:bg-fg/[0.07] aria-pressed:font-medium aria-pressed:text-fg-heading max-md:w-auto";
  const props = { url, projectId, environment, onRemove: ask };
  return (
    <section aria-label="Data" className="flex h-full flex-col">
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-line px-3">
        <div role="group" aria-label="Which data" className="flex rounded-lg bg-fg/[0.06] p-0.5">
          {(Object.keys(ENVIRONMENTS) as AppEnvironmentName[]).map((one) => (
            <button
              key={one}
              type="button"
              aria-pressed={environment === one}
              onClick={() => { setEnvironment(one); }}
              className="h-7 rounded-md px-3 text-[13px] text-fg-3 outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-accent/50 aria-pressed:bg-surface aria-pressed:text-fg aria-pressed:shadow-surface"
            >
              {ENVIRONMENTS[one]}
            </button>
          ))}
        </div>
        {data && !isEmpty && (
          <span className="ml-auto truncate text-xs text-fg-3">
            {`${(data.usedBytes / 1024 / 1024).toFixed(1)} of ${String(data.limitBytes / 1024 / 1024)} MB used`}
          </span>
        )}
        <Button look="quiet" size="icon" aria-label="Load again" className={cn(isEmpty && "ml-auto")} disabled={overview.isFetching} onClick={() => { void refresh(); }}>
          <RotateCw className="size-4" />
        </Button>
      </div>
      {overview.isPending && <Loading />}
      {overview.error && !data && <LoadError message={messageOf(overview.error)} onRetry={() => { void overview.refetch(); }} />}
      {isEmpty && (
        <div className="m-auto max-w-sm p-6 text-center">
          <Database className="mx-auto mb-3 size-8 text-fg-4" />
          <p className="font-medium text-fg-heading">{environment === "LIVE" ? "The published app has no database." : "This app has no database yet."}</p>
          <p className="mt-1 text-fg-3">
            {environment === "LIVE"
              ? "Publish a version that has one, and what people enter shows up here."
              : "Ask the AI to add accounts, or to keep data on the server, and what people enter shows up here."}
          </p>
        </div>
      )}
      {data && !isEmpty && (
        <div className="flex min-h-0 flex-1 max-md:flex-col">
          <nav aria-label="Collections" className="flex shrink-0 gap-0.5 overflow-auto border-line p-2 max-md:border-b md:w-52 md:flex-col md:border-r">
            {collections.map(({ name, count }) => (
              <button key={name} type="button" className={item} aria-pressed={collection?.name === name} onClick={() => { setChosen(name); }}>
                <span className="truncate">{name}</span><span className="text-xs text-fg-4">{count}</span>
              </button>
            ))}
            <button type="button" className={item} aria-pressed={!collection} onClick={() => { setChosen(USERS); }}>
              <span className="flex items-center gap-2"><Users className="size-3.5" />Accounts</span>
              <span className="text-xs text-fg-4">{data.users}</span>
            </button>
          </nav>
          <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 p-3">
            {collection ? (
              <>
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs text-fg-3">{collection.access ? ACCESS[collection.access] : "The app no longer uses this."}</p>
                  {collection.count > 0 && (
                    <Button
                      look="quiet"
                      size="sm"
                      onClick={() => {
                        ask({
                          path: `/collections/${encodeURIComponent(collection.name)}?${new URLSearchParams({ environment }).toString()}`,
                          title: `Delete everything in ${collection.name}?`,
                          text: `${String(collection.count)} items of the ${ENVIRONMENTS[environment].toLowerCase()} app are deleted. This cannot be undone.`,
                        });
                      }}
                    >
                      Delete all
                    </Button>
                  )}
                </div>
                <Records key={`${environment}/${collection.name}`} {...props} collection={collection.name} />
              </>
            ) : <AppUsers {...props} />}
          </div>
        </div>
      )}
      {overview.error && data && <Notice className="m-3">{messageOf(overview.error)}</Notice>}
      {removal && (
        <Confirm
          title={removal.title}
          action="Delete"
          error={remove.error ? messageOf(remove.error) : undefined}
          isPending={remove.isPending}
          onConfirm={() => { remove.mutate(removal); }}
          onClose={() => { setRemoval(undefined); }}
        >
          {removal.text}
        </Confirm>
      )}
    </section>
  );
}
