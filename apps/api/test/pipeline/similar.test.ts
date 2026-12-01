import { describe, it, expect } from 'vitest';
import { sameItem, similarity, SAME_TICKET } from '../../src/pipeline/similar.js';

describe('sameItem (I3: strict)', () => {
  it('keeps items with different numbers or codes apart', () => {
    expect(sameItem('Fix the 502 timeout on checkout', 'Fix the 504 timeout on checkout')).toBe(false);
    expect(sameItem('Deploy v2.4 on the t3.medium', 'Deploy v2.5 on the t3.medium')).toBe(false);
  });

  it('keeps a different action on the same thing apart', () => {
    expect(sameItem('fix refresh token bug', 'write tests for refresh token')).toBe(false);
    expect(sameItem('Riya to fix the refresh token login bug by Friday', 'Riya to write tests for the refresh token by Friday')).toBe(false);
  });

  it('keeps different objects apart even with the same owner and deadline', () => {
    expect(sameItem('Kabir to add a composite index on orders user_id', 'Kabir to add an index on payments user_id')).toBe(false);
  });

  it('still merges true duplicates', () => {
    expect(sameItem('Kabir fixes the Nginx proxy timeout', 'Fix the Nginx proxy timeout this week')).toBe(true);
    expect(sameItem('Razorpay webhook fails with 502 on staging', 'Razorpay webhook failing with a 502 on staging')).toBe(true);
    expect(sameItem('Add a composite index, then a Redis cache', 'Add a composite index, then a Redis cache with a 60-second TTL')).toBe(true);
    expect(sameItem('Do we need a bigger EC2 instance than the t3.medium?', 'Do we need a bigger EC2 instance than the t3.medium')).toBe(true);
  });

  it('asks more of a ticket twin than of a notes duplicate', () => {
    expect(similarity('Fix the Razorpay webhook 502 on staging', 'Razorpay webhook returns 502 on staging')).toBeLessThan(SAME_TICKET);
  });
});
