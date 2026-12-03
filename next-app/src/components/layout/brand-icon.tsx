/** Maibook app icon. Keep it compact; the brand name sits beside it in the header. */
export function BrandIcon({ size = 28, className }: { size?: number; className?: string }) {
  return <img src="/logo-icon.png" alt="" width={size} height={size} className={className} />;
}
