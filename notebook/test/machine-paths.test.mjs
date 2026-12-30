import {test} from 'node:test';
import assert from 'node:assert/strict';
import {withoutMachinePaths} from '../core/machine-paths.mjs';

test('a sentence for a person names no folder of this machine, and keeps everything else',()=>{
 for(const path of ['/dev/shm/ws/backups/x','/etc/godspeed/ai.env','/home/anna/godspeed','/opt/godspeed/kit','/usr/local/lib/x','/run/user/1000/x','/media/usb/copy','C:\\Users\\Anna\\godspeed','\\\\server\\share\\x'])
  assert.equal(withoutMachinePaths('Cannot write '+path+' now'),'Cannot write [folder] now',path);
 for(const text of ['It is tried again in 2 hours.','See /dashboard/settings#recovery','https://example.com/home/page','and/or'])assert.equal(withoutMachinePaths(text),text);
 assert.equal(withoutMachinePaths('at /tmp/a',"[path]"),'at [path]');
});
