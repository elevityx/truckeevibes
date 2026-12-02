import Footer from '@/components/layout/Footer';
import Header from '@/components/layout/Header';
import ConfirmApp from '@/components/newsletter/ConfirmApp';

export const metadata = { robots: { index: false, follow: false } };

export default function ConfirmPage() {
  return (
    <>
      <Header />
      <ConfirmApp />
      <Footer />
    </>
  );
}