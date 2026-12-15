interface BrandLogoProps {
  className?: string;
}

export function BrandLogo({ className = "w-5 h-5" }: BrandLogoProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <path
        d="M8.5 4.5H6C4.89543 4.5 4 5.39543 4 6.5V17.5C4 18.6046 4.89543 19.5 6 19.5H8.5"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M15.5 4.5H18C19.1046 4.5 20 5.39543 20 6.5V17.5C20 18.6046 19.1046 19.5 18 19.5H15.5"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M12 6.5C12.5 9.4 14.6 11.5 17.5 12C14.6 12.5 12.5 14.6 12 17.5C11.5 14.6 9.4 12.5 6.5 12C9.4 11.5 11.5 9.4 12 6.5Z"
        fill="currentColor"
      />
    </svg>
  );
}
