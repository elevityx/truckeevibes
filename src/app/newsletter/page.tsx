import type { Metadata } from 'next';
import Footer from '@/components/layout/Footer';
import Header from '@/components/layout/Header';
import SubscribeFold from '@/components/newsletter/SubscribeFold';
import './signup.css';

export const metadata: Metadata = {
  title: 'Newsletter · TruckeeVibes',
  description: 'Get local picks for Truckee and North Lake Tahoe by email, weekly or monthly.',
  robots: { index: false, follow: false },
};

export default function NewsletterPage() {
  return (
    <>
      <Header current="newsletter" />
      <main className="wrap newsletter-signup">
        <div className="pg">
          <SubscribeFold source="sheet" />
        </div>
      </main>
      <Footer showSignup={false} />
    </>
  );
}
