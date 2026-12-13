import { chromium, type BrowserContextOptions } from 'playwright';

export async function launchBrowser(headless: boolean) {
  if (!process.env.RACE_SINGLE_PROCESS) return chromium.launch({ headless });

  // Use one process per context when running under the macOS test sandbox.
  const create = async (options?: BrowserContextOptions) => {
    const browser = await chromium.launch({
      headless,
      args: ['--single-process', '--disable-gpu'],
    });
    try {
      const context = await browser.newContext(options);
      context.close = async () => browser.close();
      return context;
    } catch (error) {
      await browser.close();
      throw error;
    }
  };
  return { newContext: create, close: async () => {} } as Awaited<ReturnType<typeof chromium.launch>>;
}
