/** Plain-English label for a lead's stored status, used instead of the raw code (OPEN/WON/LOST/ARCHIVED). */
export function leadStatusLabel(status: string): string {
  switch (status) {
    case 'OPEN': return 'Open';
    case 'WON': return 'Won';
    case 'LOST': return 'Lost';
    case 'ARCHIVED': return 'Archived';
    default: return 'Unknown';
  }
}
