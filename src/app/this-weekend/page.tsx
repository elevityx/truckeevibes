import WhenRoute, { whenMetadata } from '@/components/when/WhenRoute';

export const generateMetadata = () => whenMetadata('this-weekend');

export default function ThisWeekendPage() {
  return <WhenRoute page="this-weekend" />;
}