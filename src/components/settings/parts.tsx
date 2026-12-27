export function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="rounded-lg overflow-hidden" style={{ background: "var(--color-elevated)", border: "1px solid var(--color-border)" }}>
      <div className="flex items-center px-4" style={{ height: 40, background: "var(--color-topbar)", borderBottom: "1px solid var(--color-border)" }}>
        <span className="text-[12px] font-semibold" style={{ color: "var(--color-fg-2)" }}>{title}</span>
      </div>
      {children}
    </div>
  );
}

export function SettingRow({ label, description, last, children }: {
  label: string; description?: string; last?: boolean; children: React.ReactNode
}) {
  return (
    <div className="flex items-center gap-4 px-4"
      style={{ height: description ? 56 : 52, borderBottom: last ? "none" : "1px solid var(--color-border)" }}>
      <div className="flex flex-col gap-0.5 flex-1">
        <span className="text-[13px] font-medium" style={{ color: "var(--color-fg)" }}>{label}</span>
        {description && <span className="text-[11px]" style={{ color: "var(--color-fg-3)" }}>{description}</span>}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}
