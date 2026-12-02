import Footer from '@/components/layout/Footer';
import Header from '@/components/layout/Header';
import ManageApp from '@/components/newsletter/ManageApp';

export const metadata = { robots: { index: false, follow: false } };

export default function ManagePage() {
  return (
    <>
      <Header />
      <ManageApp />
      <Footer />
    </>
  );
}