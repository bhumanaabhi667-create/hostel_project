import test from 'node:test';
import assert from 'node:assert/strict';
import {
  validateAllocationRules,
  computeRoomAvailability,
  summarizeFees,
  normalizePositiveMoney,
} from './hostelRules';

test('validateAllocationRules rejects gender mismatch', () => {
  const err = validateAllocationRules({
    studentGender: 'Female',
    hostelGenderType: 'Boys',
    occupiedCount: 0,
    capacity: 2,
    hasActiveAllocation: false,
  });
  assert.match(err ?? '', /Gender mismatch/i);
});

test('validateAllocationRules rejects full room', () => {
  const err = validateAllocationRules({
    studentGender: 'Male',
    hostelGenderType: 'Boys',
    occupiedCount: 2,
    capacity: 2,
    hasActiveAllocation: false,
  });
  assert.match(err ?? '', /capacity reached/i);
});

test('validateAllocationRules rejects duplicate active allocation', () => {
  const err = validateAllocationRules({
    studentGender: 'Male',
    hostelGenderType: 'Boys',
    occupiedCount: 1,
    capacity: 2,
    hasActiveAllocation: true,
  });
  assert.match(err ?? '', /already has an active room allocation/i);
});

test('validateAllocationRules allows valid allocation', () => {
  const err = validateAllocationRules({
    studentGender: 'Female',
    hostelGenderType: 'Girls',
    occupiedCount: 1,
    capacity: 2,
    hasActiveAllocation: false,
  });
  assert.equal(err, null);
});

test('computeRoomAvailability calculates beds and status correctly', () => {
  assert.deepEqual(computeRoomAvailability(1, 3), {
    occupiedCount: 1,
    capacity: 3,
    availableBeds: 2,
    isFull: false,
    statusLabel: 'Available',
  });
  assert.deepEqual(computeRoomAvailability(2, 2), {
    occupiedCount: 2,
    capacity: 2,
    availableBeds: 0,
    isFull: true,
    statusLabel: 'Full',
  });
});

test('summarizeFees totals paid and due accurately', () => {
  const summary = summarizeFees([
    { amount: 450, status: 'Paid' },
    { amount: 450, status: 'Due' },
    { amount: 460.5, status: 'Paid' },
  ]);
  assert.deepEqual(summary, {
    totalPaid: 910.5,
    totalDue: 450,
    paidCount: 2,
    dueCount: 1,
  });
});

test('normalizePositiveMoney validates decimal amounts', () => {
  assert.equal(normalizePositiveMoney('450.5'), 450.5);
  assert.equal(normalizePositiveMoney('-10'), null);
  assert.equal(normalizePositiveMoney('abc'), null);
});
