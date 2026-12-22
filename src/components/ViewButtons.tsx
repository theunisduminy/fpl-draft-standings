import { ReactNode } from 'react';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';

interface ViewButtonOption {
  value: string;
  label: ReactNode;
}

interface ViewButtonsProps {
  options: ViewButtonOption[];
  activeValue: string;
  onValueChange: (value: string) => void;
}

export default function ViewButtons({
  options,
  activeValue,
  onValueChange,
}: ViewButtonsProps) {
  return (
    <ToggleGroup
      type='single'
      value={activeValue}
      onValueChange={(value) => {
        if (value) onValueChange(value);
      }}
      className='flex flex-wrap gap-2'
    >
      {options.map((option) => (
        <ToggleGroupItem
          key={option.value}
          value={option.value}
          className='min-h-11 rounded-lg border border-white/20 bg-surface px-4 py-2 text-sm font-medium text-white/70 transition-colors duration-150 hover:border-brand-cyan/50 hover:bg-surface-hover hover:text-white data-[state=on]:border-brand-cyan data-[state=on]:bg-brand-cyan/20 data-[state=on]:text-brand-cyan'
        >
          {option.label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}
