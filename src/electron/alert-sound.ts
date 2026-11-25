import { execFile } from 'node:child_process';
import { shell } from 'electron';

export const macCriticalSound = 'Funk';

export function createCriticalSoundPlayer() {
  let playing = false;
  return () => {
    if (playing) return;
    playing = true;
    const beepTwice = () => {
      shell.beep();
      setTimeout(() => { shell.beep(); playing = false; }, 650).unref();
    };
    if (process.platform !== 'darwin') { beepTwice(); return; }
    // An audible foreground alert without raising a second system notification.
    execFile('/usr/bin/afplay', [`/System/Library/Sounds/${macCriticalSound}.aiff`], { timeout: 5000 }, (error) => {
      if (error) beepTwice();
      else playing = false;
    });
  };
}
