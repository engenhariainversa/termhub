import { Text, View } from 'react-native';
import { dayLabel } from '../model/day';

/** The line where the day changes in the thread (TER-1267): "Hoje", "Ontem" or a short date between two hairlines. */
export function DayLine({ at }: { at: string }) {
  return (
    <View testID="day-line" accessibilityRole="header" className="flex-row items-center gap-3">
      <View className="h-px flex-1 bg-app-border" />
      <Text className="text-[11px] text-app-muted">{dayLabel(at)}</Text>
      <View className="h-px flex-1 bg-app-border" />
    </View>
  );
}
