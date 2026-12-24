// Unit tests for the ranking engine. No database needed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  scoreMatch, availabilityGrid, distanceFactor, skillsFactor, experienceFactor, availabilityFactor, certificationsFactor, payFactor, DEFAULT_WEIGHTS,
} from '../src/services/matching.js';

const job = {
  skills: ['Meal prep', 'CPR'], certifications: ['CPR'], experience_years: 2,
  schedule: { mon: ['morning'], wed: ['morning'] }, start_date: '2027-01-10',
  pay_min: 20, pay_max: 25, pay_unit: 'hour', employment_type: 'part_time',
};
const strong = {
  skills: ['meal prep', 'cpr', 'Driving'], certifications: ['CPR'], experience_years: 5,
  availability: { mon: ['morning'], wed: ['morning', 'evening'] }, available_from: '2027-01-01',
  rate_min: 22, max_travel_miles: 25, employment_types: ['part_time'],
};
const weak = {
  skills: [], certifications: [], experience_years: 0, availability: { sat: ['evening'] },
  available_from: '2027-03-01', rate_min: 40, max_travel_miles: 5, employment_types: ['full_time'],
};

test('a strong nearby candidate outranks a weak distant one', () => {
  const a = scoreMatch(job, strong, { distanceMiles: 2, radius: 25 });
  const b = scoreMatch(job, weak, { distanceMiles: 20, radius: 25 });
  assert.ok(a.score > 85, `strong score ${a.score}`);
  assert.ok(b.score < 30, `weak score ${b.score}`);
  assert.ok(a.score > b.score);
});

test('scores are 0-100 integers and every factor is explained', () => {
  const m = scoreMatch(job, strong, { distanceMiles: 3, radius: 25 });
  assert.ok(Number.isInteger(m.score) && m.score >= 0 && m.score <= 100);
  for (const f of ['distance', 'skills', 'experience', 'availability', 'certifications', 'pay']) {
    assert.equal(typeof m.factors[f].detail, 'string');
    assert.ok(m.factors[f].score >= 0 && m.factors[f].score <= 1);
  }
  assert.ok(m.reasons.some(r => r.includes('miles away')));
  assert.ok(m.reasons.some(r => r.includes('2 of 2 required skills')));
});

test('weights change the ranking (Super Admin configurable)', () => {
  const near = { ...weak, skills: [] }, skilled = { ...strong };
  const distanceOnly = { distance: 100, skills: 0, experience: 0, availability: 0, certifications: 0, pay: 0 };
  const skillsOnly = { distance: 0, skills: 100, experience: 0, availability: 0, certifications: 0, pay: 0 };
  assert.ok(scoreMatch(job, near, { distanceMiles: 0.5, radius: 25, weights: distanceOnly }).score >
            scoreMatch(job, skilled, { distanceMiles: 20, radius: 25, weights: distanceOnly }).score);
  assert.ok(scoreMatch(job, skilled, { distanceMiles: 20, radius: 25, weights: skillsOnly }).score >
            scoreMatch(job, near, { distanceMiles: 0.5, radius: 25, weights: skillsOnly }).score);
});

test('distance: closer is better, zero at the radius edge, halved beyond travel range', () => {
  assert.equal(distanceFactor(0.5, 25).score, 1);
  assert.ok(distanceFactor(5, 25).score > distanceFactor(15, 25).score);
  assert.equal(distanceFactor(25, 25).score, 0);
  assert.equal(distanceFactor(10, 20, 5).score, 0.25);
});

test('skills and certifications match case-insensitively and list what is missing', () => {
  const s = skillsFactor(['Meal prep', 'Dementia care'], ['MEAL PREP']);
  assert.equal(s.score, 0.5);
  assert.deepEqual(s.missing, ['Dementia care']);
  assert.equal(skillsFactor([], ['x']).score, 1);
  assert.equal(certificationsFactor(['CNA'], []).score, 0);
});

test('experience scales up to the requirement', () => {
  assert.equal(experienceFactor(4, 2).score, 0.5);
  assert.equal(experienceFactor(2, 10).score, 1);
  assert.equal(experienceFactor(0, 0).score, 1);
});

test('availability: shift overlap, and a late start date lowers the score', () => {
  const sched = { mon: ['morning'], tue: ['morning'] };
  assert.equal(availabilityFactor(sched, null, { mon: ['morning'] }, null).score, 0.5);
  assert.equal(availabilityFactor(sched, null, { mon: ['morning'], tue: ['morning'] }, null).score, 1);
  assert.equal(availabilityFactor({}, null, {}, null).score, 1); // flexible job
  const onTime = availabilityFactor(sched, '2027-01-10', { mon: ['morning'], tue: ['morning'] }, '2027-01-05');
  const late = availabilityFactor(sched, '2027-01-10', { mon: ['morning'], tue: ['morning'] }, '2027-01-25');
  assert.equal(onTime.score, 1);
  assert.equal(late.score, 0.5); // 15 days late of 30
  assert.match(late.detail, /15 days after the job starts/);
  assert.match(onTime.detail, /Can start by/);
});

test('exact availability turns into job shifts (half a shift or more counts; overnight crosses midnight)', () => {
  const av = { tz: 'America/Chicago', days: {
    mon: [{ from: '09:00', to: '17:00' }],   // morning 3 of 6 h, afternoon all
    tue: [{ from: '10:00', to: '12:00' }],   // 2 of 6 morning hours: not enough
    fri: [{ from: '22:00', to: '06:00' }],   // Friday overnight
    sun: [{ from: '18:00', to: '23:30' }],   // evening; 1.5 of 8 overnight hours
  } };
  assert.deepEqual(availabilityGrid(av), { mon: ['morning', 'afternoon'], fri: ['overnight'], sun: ['evening'] });
  assert.deepEqual(availabilityGrid({ mon: ['morning'] }), { mon: ['morning'] }); // older format kept
  const sched = { mon: ['morning'], fri: ['overnight'], tue: ['morning'] };
  assert.equal(availabilityFactor(sched, null, av, null).score, 2 / 3);
});

test('pay compares hourly equivalents, including yearly salaries', () => {
  assert.equal(payFactor({ pay_max: 25, pay_unit: 'hour' }, { rate_min: 20 }).score, 1);
  assert.equal(payFactor({ pay_max: 41600, pay_unit: 'year' }, { rate_min: 20 }).score, 1); // $20/hr
  assert.equal(payFactor({ pay_max: 10, pay_unit: 'hour' }, { rate_min: 20 }).score, 0.5);
});

test('non-preferred employment type is noted as a gap and lowers the score', () => {
  const pref = scoreMatch(job, strong, { distanceMiles: 2, radius: 25 });
  const other = scoreMatch(job, { ...strong, employment_types: ['full_time'] }, { distanceMiles: 2, radius: 25 });
  assert.ok(other.score < pref.score);
  assert.ok(other.gaps.some(g => g.includes('preferred employment')));
});

test('the score depends only on job-related inputs', () => {
  // Adding unrelated personal fields must not change anything.
  const a = scoreMatch(job, strong, { distanceMiles: 2, radius: 25, weights: DEFAULT_WEIGHTS });
  const b = scoreMatch(job, { ...strong, age: 70, gender: 'x', religion: 'y' }, { distanceMiles: 2, radius: 25, weights: DEFAULT_WEIGHTS });
  assert.deepEqual(a, b);
});
