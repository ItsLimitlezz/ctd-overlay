// The recipe a show's timeline is built from when nobody chose another (09 §9.5): at each act's
// start, that act is on and its title card shows (the headliner's own intro where the template has
// one), the Event Intro 5 minutes in, and now playing every 10 minutes until the next act. Every
// show builds from its lineup with it until the operator stops building (recipeOff).
export const DEFAULT_RECIPE = Object.freeze({ titleCard: true, introOffsetMin: 5, nowPlayingEveryMin: 10, headliner: true });
