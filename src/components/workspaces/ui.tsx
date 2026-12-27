import { useEffect, type ReactNode, type ButtonHTMLAttributes } from "react";

type Kind = "primary" | "secondary" | "danger";
const STYLE: Record<Kind, React.CSSProperties> = {
  primary: { background: "var(--color-accent)", color: "#fff", border: "1px solid var(--color-accent)" },
  secondary: { background: "var(--color-input)", color: "var(--color-fg)", border: "1px solid var(--color-border)" },
  danger: { background: "#EF444415", color: "#EF4444", border: "1px solid #EF444440" },
};

export function Button({ kind = "secondary", style, className = "", ...rest }:
  { kind?: Kind } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button {...rest}
      className={`flex items-center justify-center gap-1.5 px-3 rounded-md text-[12px] font-medium transition-opacity hover:opacity-80 disabled:opacity-40 ${className}`}
      style={{ height: 32, ...STYLE[kind], ...style }} />
  );
}

export function TextInput(props: React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input {...props}
      className="w-full px-3 rounded-md text-[12px] outline-none"
      style={{ height: 34, background: "var(--color-input)", border: "1px solid var(--color-border)", color: "var(--color-fg)", ...props.style }} />
  );
}

export function Dialog({ title, description, width = 440, onClose, children }: {
  title: string; description?: ReactNode; width?: number; onClose: () => void; children: ReactNode;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-[105] flex items-center justify-center" style={{ background: "#00000090" }}
      onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div role="dialog" aria-modal="true" aria-label={title} className="rounded-xl flex flex-col gap-4 p-6"
        style={{ width, maxWidth: "92vw", background: "var(--color-card)", border: "1px solid var(--color-border)", boxShadow: "0 16px 48px #00000080" }}>
        <div className="flex flex-col gap-1.5">
          <span className="text-[16px] font-semibold" style={{ color: "var(--color-fg)", letterSpacing: "-0.2px" }}>{title}</span>
          {description && <span className="text-[12px] leading-relaxed" style={{ color: "var(--color-fg-3)" }}>{description}</span>}
        </div>
        {children}
      </div>
    </div>
  );
}

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
