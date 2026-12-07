export type Gender = 'Male' | 'Female';
export type HostelGenderType = 'Boys' | 'Girls';
export type FeeStatus = 'Paid' | 'Due';
export type ComplaintCategory = 'Electrical' | 'Plumbing' | 'Wi-Fi';
export type ComplaintStatus = 'Open' | 'Resolved';

export interface AllocationValidationInput {
  studentGender: Gender;
  hostelGenderType: HostelGenderType;
  occupiedCount: number;
  capacity: number;
  hasActiveAllocation: boolean;
  isEndDateSet?: boolean;
}

export function validateAllocationRules(input: AllocationValidationInput): string | null {
  if (input.hasActiveAllocation && !input.isEndDateSet) {
    return 'This student already has an active room allocation. End or vacate the current allocation first.';
  }
  const expectedHostelGender: HostelGenderType = input.studentGender === 'Male' ? 'Boys' : 'Girls';
  if (input.hostelGenderType !== expectedHostelGender) {
    return `Gender mismatch: ${input.studentGender} students cannot be allocated to a ${input.hostelGenderType} hostel.`;
  }
  if (input.occupiedCount >= input.capacity) {
    return `Room capacity reached (${input.occupiedCount}/${input.capacity} beds occupied). Choose another room.`;
  }
  return null;
}

export function computeRoomAvailability(occupiedCount: number, capacity: number) {
  const safeCap = Math.max(0, Math.floor(capacity));
  const safeOcc = Math.max(0, Math.floor(occupiedCount));
  const availableBeds = Math.max(0, safeCap - safeOcc);
  return {
    occupiedCount: safeOcc,
    capacity: safeCap,
    availableBeds,
    isFull: safeOcc >= safeCap,
    statusLabel: safeOcc >= safeCap ? 'Full' : 'Available',
  };
}

export function summarizeFees(fees: Array<{ amount: number; status: FeeStatus }>) {
  let totalPaid = 0;
  let totalDue = 0;
  let paidCount = 0;
  let dueCount = 0;
  for (const fee of fees) {
    const val = Number(fee.amount) || 0;
    if (fee.status === 'Paid') {
      totalPaid += val;
      paidCount += 1;
    } else {
      totalDue += val;
      dueCount += 1;
    }
  }
  return {
    totalPaid: Number(totalPaid.toFixed(2)),
    totalDue: Number(totalDue.toFixed(2)),
    paidCount,
    dueCount,
  };
}

export function normalizePositiveMoney(raw: string): number | null {
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) return null;
  return Number(parsed.toFixed(2));
}
