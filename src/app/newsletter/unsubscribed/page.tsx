import Footer from '@/components/layout/Footer';
import Header from '@/components/layout/Header';
import UnsubApp from '@/components/newsletter/UnsubApp';

export const metadata = { robots: { index: false, follow: false } };

export default function UnsubscribedPage() {
  return (
    <>
      <Header />
      <UnsubApp />
      <Footer />
    </>
  );
}