import { useId } from "react";
// Original Cadrega-2 main timeline glyph, reused with project-owner permission.
export function RunFileSummaryDocumentIcon() {
  const iconId = useId().replace(/:/g, "");
  const clipPathId = `run-file-summary-document-clip-${iconId}`;
  const gradientId = `run-file-summary-document-gradient-${iconId}`;

  return (
    <svg
      className="cadrega-run-file-summary__document-icon"
      data-cadrega-run-file-summary-document-icon
      xmlns="http://www.w3.org/2000/svg"
      width="52"
      height="68"
      viewBox="0 0 52 68"
      fill="none"
      focusable="false"
      aria-hidden="true"
    >
      <g clipPath={`url(#${clipPathId})`}>
        <path
          d="M39.627 9.11133C39.6461 10.4859 40.7718 11.5878 42.1465 11.5771L50.001 11.5156L39.5254 1.8457L39.627 9.11133Z"
          fill="var(--cadrega-run-file-document-fill)"
        />
        <path
          d="M46 67C48.7614 67 51 64.7614 51 62V12.5068L42.1543 12.5762C40.2297 12.5912 38.6537 11.0494 38.627 9.125L38.5137 1H6C3.23858 1 1 3.23858 1 6V62C1 64.7614 3.23858 67 6 67H46Z"
          fill="var(--cadrega-run-file-document-highlight)"
          fillOpacity="0.12"
        />
        <path
          d="M46 67C48.7614 67 51 64.7614 51 62V12.5068L42.1543 12.5762C40.2297 12.5912 38.6537 11.0494 38.627 9.125L38.5137 1H6C3.23858 1 1 3.23858 1 6V62C1 64.7614 3.23858 67 6 67H46Z"
          fill="var(--cadrega-run-file-document-fill)"
        />
        <path
          d="M46 67C48.7614 67 51 64.7614 51 62V12.5068L42.1543 12.5762C40.2297 12.5912 38.6537 11.0494 38.627 9.125L38.5137 1H6C3.23858 1 1 3.23858 1 6V62C1 64.7614 3.23858 67 6 67H46Z"
          fill={`url(#${gradientId})`}
        />
        <path
          fillRule="evenodd"
          clipRule="evenodd"
          d="M0 6V62C0 65.3137 2.68629 68 6 68V67C3.23858 67 1 64.7614 1 62V6C1 3.23858 3.23858 1 6 1H38.5137L38.627 9.125C38.6537 11.0494 40.2297 12.5912 42.1543 12.5762L51 12.5068V62C51 64.7614 48.7614 67 46 67V68C49.3137 68 52 65.3137 52 62V12L39 0H6C2.68629 0 0 2.68629 0 6ZM42.1465 11.5771C40.7718 11.5878 39.6461 10.4859 39.627 9.11133L39.5254 1.8457L50.001 11.5156L42.1465 11.5771Z"
          fill="var(--cadrega-run-file-document-border)"
        />
        <path
          d="M6 68H46V67H6V68Z"
          fill="var(--cadrega-run-file-document-border)"
        />
        <path
          d="M26 21.75V34.5833"
          stroke="var(--cadrega-run-file-document-glyph)"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M19.5833 28.1665H32.4166"
          stroke="var(--cadrega-run-file-document-glyph)"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M19.5833 38.25H32.4166"
          stroke="var(--cadrega-run-file-document-glyph)"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </g>
      <defs>
        <linearGradient
          id={gradientId}
          x1="26"
          y1="-3.26245e-08"
          x2="26"
          y2="68"
          gradientUnits="userSpaceOnUse"
        >
          <stop
            stopColor="var(--cadrega-run-file-document-highlight)"
            stopOpacity="0.03"
          />
          <stop
            offset="1"
            stopColor="var(--cadrega-run-file-document-highlight)"
            stopOpacity="0"
          />
        </linearGradient>
        <clipPath id={clipPathId}>
          <rect width="52" height="68" fill="white" />
        </clipPath>
      </defs>
    </svg>
  );
}
