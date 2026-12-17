export function PersistenceNotice({
  children = "Изменения на этом экране пока живут только в браузере. Сохранение появится после подключения backend и миграций.",
}: {
  children?: string;
}) {
  return (
    <div
      role="status"
      className="rounded-xl border border-amber-500/25 bg-amber-500/8 px-3.5 py-2.5 text-sm leading-relaxed text-foreground/85"
    >
      {children}
    </div>
  );
}
