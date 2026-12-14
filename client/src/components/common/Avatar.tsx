import { useState } from 'react';

export function Avatar({ src, alt, className }: { src?: string | null; alt?: string | null; className?: string }) {
  const [unavailable, setUnavailable] = useState<string | null>(null);
  if (src && src !== unavailable) {
    return <img src={src} alt={alt ?? ''} className={className} referrerPolicy="no-referrer" onError={() => setUnavailable(src)} />;
  }
  const initials = (alt ?? '').trim().split(/\s+/u).slice(0, 2).map((word) => Array.from(word)[0]).join('').toUpperCase();
  return (
    <span role="img" aria-label={alt ?? 'Profile'}
      className={`inline-flex shrink-0 items-center justify-center bg-teal-700 font-semibold text-white ${className ?? ''}`}>
      {initials || '?'}
    </span>
  );
}
