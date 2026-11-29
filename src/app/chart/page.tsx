import Nav from '@/components/Nav';
import ChartApp from './ChartApp';

export const metadata = {
  title: 'AI Chart Command Center | Dark Venus',
};

export default function ChartPage() {
  return (
    <div className="flex min-h-screen flex-col bg-slate-950">
      <Nav />
      <main className="flex flex-1 flex-col">
        <ChartApp />
      </main>
    </div>
  );
}
