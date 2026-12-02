interface ReweDigitalLogoProps {
  variant?: 'dark-bg' | 'light-bg';
}

/**
 * Stacked REWE DIGITAL brand mark inspired by rewe-digital.com/en.
 */
export function ReweDigitalLogo({ variant = 'dark-bg' }: ReweDigitalLogoProps) {
  const isDark = variant === 'dark-bg';
  return (
    <div className="inline-flex flex-col leading-none select-none">
      <span
        className={`text-[11px] font-extrabold tracking-[0.2em] ${
          isDark ? 'text-rewe-lime' : 'text-rewe-navy'
        }`}
      >
        REWE
      </span>
      <span
        className={`mt-0.5 border px-1.5 py-[2px] font-mono text-[10px] font-bold tracking-[0.14em] ${
          isDark
            ? 'border-rewe-lime text-rewe-lime'
            : 'border-rewe-navy bg-rewe-navy text-rewe-lime'
        }`}
      >
        DIGITAL
      </span>
    </div>
  );
}
