import type { ComponentProps } from 'react';

// Public pages are served as HTML assets, so navigation loads a full document.
export default function DocumentLink(props: ComponentProps<'a'>) {
  return <a {...props} />;
}
