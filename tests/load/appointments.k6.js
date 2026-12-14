import http from 'k6/http';
import { check } from 'k6';

const base = __ENV.MEDICONNECT_FIXTURE_URL;
const token = __ENV.MEDICONNECT_FIXTURE_TOKEN;
if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(base ?? '') || !token) {
  throw new Error('Run this workload through the isolated local fixture runner');
}

export const options = {
  scenarios: {
    authenticated_reads: {
      executor: 'constant-arrival-rate',
      rate: 60,
      timeUnit: '1s',
      duration: '10s',
      preAllocatedVUs: 10,
      maxVUs: 30,
    },
  },
  thresholds: { http_req_failed: ['rate==0'], checks: ['rate==1'], dropped_iterations: ['count==0'] },
  summaryTrendStats: ['min', 'med', 'p(95)', 'p(99)', 'max', 'count'],
};

export default function run() {
  const response = http.get(`${base}/api/appointments`, {
    headers: { Authorization: `Bearer ${token}` },
    tags: { name: 'list-appointments' },
  });
  check(response, { 'appointment list returned': (result) => result.status === 200 && result.json('appointments')?.length === 20 });
}
