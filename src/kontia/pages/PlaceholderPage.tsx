import { Wrench } from 'lucide-react';
import { NavIcon } from '../components/layout/NavIcon';

interface PlaceholderPageProps {
  title: string;
  description: string;
  icon: string;
}

export function PlaceholderPage({ title, description, icon }: PlaceholderPageProps) {
  return (
    <div className="p-space-lg max-w-[1600px] mx-auto">
      <div className="flex items-center gap-space-sm mb-space-lg">
        <span className="text-secondary"><NavIcon nombre={icon} size={28} /></span>
        <div>
          <h1 className="font-headline-xl font-bold tracking-tight">{title}</h1>
          <p className="font-body-md text-on-surface-variant">{description}</p>
        </div>
      </div>

      <div className="bg-surface-container-lowest rounded-xl p-space-2xl shadow-sm text-center">
        <Wrench size={48} className="mx-auto text-on-surface-variant" aria-hidden="true" />
        <p className="font-headline-md font-semibold mt-space-md">
          Módulo en construcción
        </p>
        <p className="font-body-md text-on-surface-variant mt-space-xs">
          Esta sección estará disponible en la siguiente fase del desarrollo.
        </p>
      </div>
    </div>
  );
}
