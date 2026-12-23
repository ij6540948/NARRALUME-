import { driver } from 'driver.js';
import 'driver.js/dist/driver.css';

const SEEN = 'narralume.tour.seen';
export const tourSeen = () => window.localStorage.getItem(SEEN) === 'yes';

/** 第一次打开时带着走一遍，之后在头像菜单里随时能再看。 */
export function startTour() {
  window.localStorage.setItem(SEEN, 'yes');
  driver({
    showProgress: true,
    progressText: '第 {{current}} 步，共 {{total}} 步',
    nextBtnText: '下一步',
    prevBtnText: '上一步',
    doneBtnText: '知道了',
    popoverClass: 'narralume-tour',
    steps: [
      { element: '[data-testid="home-prompt-input"]', popover: { title: '从一句话开始', description: '写下想拍什么就行。整篇小说、剧本、资料也可以直接放进来。' } },
      { element: '[data-tour="modes"]', popover: { title: '选一种做法', description: '第一次用，选“引导制作”，每一步都会停下来给你看。想省事选“自动成片”。中途随时能换，内容不会丢。' } },
      { element: '[data-testid="nav-media"]', popover: { title: '找灵感、做角色', description: '看国内外正在爆的片子，照着它的路子写你的版本；角色、场景、道具也在这里做。' } },
      { element: '[data-testid="nav-studio"]', popover: { title: '直接做一张图、一段视频', description: '不想建项目，只要一张图、一句配音、一段音乐，到工作台直接做。' } },
      { element: '[data-testid="top-bell"]', popover: { title: '不用守着', description: '要你拿主意的事、正在做的和做好的，都在铃铛里。' } },
      { element: '[data-testid="nav-settings"]', popover: { title: '接上电脑和 AI', description: '在这里登录你自己的 AI，接入显卡电脑，下载模型。' } },
    ],
  }).drive();
}
