const T = 'Create a game';
const D = 'Create your own betting game on The Crazy Game. Set the timer, ROI rate, host fee, and salvador mode.';

export const metadata = {
  title: T,
  description: D,
  alternates: { canonical: '/create' },
  openGraph: {
    title: `${T} | The Crazy Game`,
    description: D,
    url: '/create',
    images: ['/opengraph-image'],   // a page's own openGraph block replaces the site's whole, picture included
  },
  twitter: {
    card: 'summary_large_image',
    title: `${T} | The Crazy Game`,
    description: D,
    images: ['/opengraph-image'],
  },
};

export default function CreateLayout({ children }) {
  return children;
}
