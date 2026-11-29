export function BrandMark({ className = 'w-6 h-6' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <path
        d="M12 2.5L20 6.5V12.5C20 17.2 16.5 20.6 12 22C7.5 20.6 4 17.2 4 12.5V6.5L12 2.5Z"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinejoin="round"
        className="text-cyan-400"
      />
      <path
        d="M12 6.8L16.2 15.8H13.7L12 11.9L10.3 15.8H7.8L12 6.8Z"
        fill="currentColor"
        className="text-cyan-300"
      />
      <circle cx="12" cy="15.8" r="1.1" fill="#070A10" />
    </svg>
  );
}
