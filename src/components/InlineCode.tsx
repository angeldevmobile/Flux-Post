/** Texto con `codigo` entre comillas invertidas, que es como se escriben las novedades. */
export function InlineCode({ text }: { text: string }) {
  return (
    <>
      {text.split("`").map((part, i) => i % 2 === 0 ? part : (
        <code key={i} className="px-1 rounded" style={{
          fontFamily: "Geist Mono, monospace", fontSize: "0.92em",
          background: "var(--color-accent-10)", color: "var(--color-fg)",
        }}>{part}</code>
      ))}
    </>
  );
}
