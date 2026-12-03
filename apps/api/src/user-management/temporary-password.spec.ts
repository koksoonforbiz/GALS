/** Temporary passwords meet the password policy (12+, digit, lower, upper, special). */
import { meetsPasswordPolicy } from '@ats/shared';
import { generateTemporaryPassword, TEMPORARY_PASSWORD_LENGTH } from './user-management.service';

describe('generateTemporaryPassword', () => {
  it('always meets the password policy', () => {
    for (let i = 0; i < 2_000; i++) {
      const p = generateTemporaryPassword();
      expect(p).toHaveLength(TEMPORARY_PASSWORD_LENGTH);
      expect(meetsPasswordPolicy(p)).toBe(true);
    }
  });

  it('leaves out look-alike characters and does not repeat itself', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 500; i++) {
      const p = generateTemporaryPassword();
      expect(p).not.toMatch(/[0O1lI]/);
      seen.add(p);
    }
    expect(seen.size).toBe(500);
  });
});

describe('meetsPasswordPolicy', () => {
  it('matches the shared policy', () => {
    expect(meetsPasswordPolicy('Abcdef12')).toBe(false); // the old 8-character format
    expect(meetsPasswordPolicy('Abcdefgh1234')).toBe(false); // no special character
    expect(meetsPasswordPolicy('Abcdefgh123!')).toBe(true);
  });
});
