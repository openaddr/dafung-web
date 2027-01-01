export function HandIcon({ crossed }: { crossed: boolean }) {
  return (
    <svg
      aria-hidden="true"
      width={14}
      height={12}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
    >
      <path d="m4 12-2-1.5V2h8v1M6 4l8 1.5-1.5 9-8-1.5zM7 7l5 1m-5 1.5 4 1" />
      {crossed && (
        <path d="M2 14 14 2" stroke="var(--color-danger)" strokeWidth="3" strokeLinecap="round" />
      )}
    </svg>
  );
}
