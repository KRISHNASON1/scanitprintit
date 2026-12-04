// OpenNext generates this entry point after the Next.js build and type check.
declare module '*/.open-next/worker.js' {
  const worker: {
    fetch(request: Request, env: object, context: object): Promise<Response>;
  };
  export default worker;
}
