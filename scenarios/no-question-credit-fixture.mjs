import https from 'node:https';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';

const original = https.request;
https.request = function (url, options, onResponse) {
  let data;
  if (url instanceof URL && options?.method === 'GET') {
    if (url.href === 'https://openrouter.ai/api/v1/key') data = {usage_daily: 0};
    if (url.href === 'https://openrouter.ai/api/v1/credits') {
      data = {balance: process.env.GODSPEED_SCENARIO_LOW_CREDIT === '1' ? 4 : 20};
    }
  }
  if (!data) return original.apply(this, arguments);
  const request = new EventEmitter();
  request.end = () => {
    const response = new PassThrough();
    Object.assign(response, {statusCode: 200, statusMessage: 'OK', headers: {'content-type': 'application/json'}});
    onResponse(response);
    response.end(JSON.stringify({data}));
  };
  return request;
};
