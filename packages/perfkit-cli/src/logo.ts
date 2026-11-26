/**
 * The perfkit-cli wordmark, drawn like e2e's: full blocks, rows stacked with no blank row between them, in the terminal's own
 * foreground. Printed only where a terminal wide enough can show it.
 */
const BARS = [
  '#######...#######..######...#######...######..#######...#######...######',
  '##....##..##.......##...##..##.......##.......##....##..##.......##.....',
  '#######...#####....######...#####.....#####...#######...#####....##.....',
  '##........##.......##..##...##............##..##........##.......##.....',
  '##........#######..##...##..##.......######...##........#######...######',
];
const LOGO = BARS.map((bar) => bar.replaceAll('#', '█').replaceAll('.', ' ').trimEnd());
const WIDTH = BARS[0].length;

/** The logo as text with a blank line above and below, or empty when `stream` is not a terminal at least two columns wider than it. */
export function logoBanner(stream: { isTTY?: boolean; columns?: number }): string {
  return stream.isTTY === true && (stream.columns || 80) >= WIDTH + 2 ? `\n${LOGO.join('\n')}\n\n` : '';
}
