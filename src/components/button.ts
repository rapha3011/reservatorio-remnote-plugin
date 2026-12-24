export const btn = (bg: string, color = 'white'): React.CSSProperties => ({
  padding: '6px 10px',
  borderRadius: 6,
  border: bg === 'transparent' ? '1px solid #9ca3af' : 'none',
  background: bg,
  color,
  fontWeight: 600,
  fontSize: 13,
  cursor: 'pointer',
});
