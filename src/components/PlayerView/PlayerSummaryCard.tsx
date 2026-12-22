// components/PlayerView/PlayerSummaryCard.tsx
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { LiveGameweekBadge } from '@/components/LiveGameweekBadge';
import {
  Trophy,
  Zap,
  Award,
  Frown,
  BarChart3,
  BeerIcon,
  Target,
} from 'lucide-react';

import type { PlayerProfile } from '@/interfaces/players';

interface PlayerSummaryCardProps {
  player: PlayerProfile;
  /**
   * The gameweek still being played, or `null`. The F1 score and ranking
   * already include it, so the card says so rather than presenting them as
   * settled.
   */
  provisionalGameweek: number | null;
}

export function PlayerSummaryCard({
  player,
  provisionalGameweek,
}: PlayerSummaryCardProps) {
  const { stats } = player;

  const statItems = [
    {
      icon: <Trophy className='h-5 w-5 text-yellow-400' />,
      label: 'F1 score',
      value: player.f1_score || 0,
      color: 'text-yellow-400',
    },
    {
      icon: <Target className='h-5 w-5 text-brand-cyan' />,
      label: 'F1 ranking',
      value: `#${player.f1_ranking || 'N/A'}`,
      color: 'text-brand-cyan',
    },
    {
      icon: <Zap className='h-5 w-5 text-brand-green' />,
      label: 'Average points',
      value: stats.averagePoints,
      color: 'text-brand-green',
    },
    {
      icon: <Award className='h-5 w-5 text-emerald-400' />,
      label: 'Best gameweek',
      value: `GW${stats.bestGameweek.gameweek}: ${stats.bestGameweek.points}pts`,
      color: 'text-emerald-400',
    },
    {
      icon: <Frown className='h-5 w-5 text-red-400' />,
      label: 'Worst gameweek',
      value: `GW${stats.worstGameweek.gameweek}: ${stats.worstGameweek.points}pts`,
      color: 'text-red-400',
    },
    {
      icon: <BeerIcon className='h-5 w-5 text-amber-400' />,
      label: 'Rumblers',
      value: stats.rumblerCount,
      color: 'text-amber-400',
    },
    {
      icon: <BarChart3 className='h-5 w-5 text-purple-400' />,
      label: 'Total points',
      value: stats.totalPoints,
      color: 'text-purple-400',
    },
  ];

  return (
    <Card className='h-full border-white/10 bg-surface'>
      <CardHeader className='pb-3'>
        <CardTitle className='text-base text-white md:text-lg'>
          Player stats
        </CardTitle>
        {provisionalGameweek != null && (
          <LiveGameweekBadge
            gameweek={provisionalGameweek}
            className='self-start'
          />
        )}
      </CardHeader>
      <CardContent>
        <div className='grid grid-cols-2 gap-3'>
          {statItems.map((item) => (
            <div
              key={item.label}
              className='rounded-md bg-surface-inset p-3 transition-colors hover:bg-surface-inset/80'
            >
              <div className='mb-2 flex items-center gap-2'>
                {item.icon}
                <p className='text-xs text-white/50'>{item.label}</p>
              </div>
              <p
                className={`text-sm font-bold tabular-nums md:text-base ${item.color}`}
              >
                {item.value}
              </p>
            </div>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}
