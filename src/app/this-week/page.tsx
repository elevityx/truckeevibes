import WhenRoute, { whenMetadata } from '@/components/when/WhenRoute';

export const generateMetadata = () => whenMetadata('this-week');

export default function ThisWeekPage() {
  return <WhenRoute page="this-week" />;
}