/**
 * Word codes: a few words two people can compare out loud (spec/identity-checks.md). 256 common
 * English words, no two alike in their first four letters or fewer than three letters apart, so
 * that one misheard on the phone is noticed. `word-code.test.js` holds the list to that.
 */
export const CODE_WORDS = Object.freeze(`
abacus acorn airport album alpine amber anchor angel ankle antelope apron aquarium armchair astronaut
autumn avocado backpack badge bakery balcony ballet barnacle barrel beach beaver berry bicycle birthday
biscuit blizzard blossom blueberry bonnet bookcase bracket breakfast bubble bulldog butter cabin
calendar captain caramel carpet castle cathedral cedar cement chimney cinema circus classroom clover
cobbler coconut compass concert copper coral cotton cousin cowboy cradle crayon crystal cucumber cupcake
cushion cyclone daisy desert detective diamond dolphin donkey doughnut drawer drum eagle easel echo
elephant emerald factory farmer feather fiddle finger fisherman flamingo flashlight football forest
fossil fountain fridge frosting galaxy garlic gazelle gemstone giraffe goblet gondola gorilla granite
grape guitar gymnast harbor hedgehog horizon horseshoe hotel hurricane husky iceberg igloo indigo island
ivory jaguar jasmine jellyfish jewel jungle kangaroo kayak kennel kettle keyboard kitchen koala ladder
ladybug lagoon landscape lantern lasso lavender lemon leopard library lighthouse limestone lobster
marathon marble meadow mechanic mermaid moonlight mosaic muffin museum mushroom mustard napkin necklace
nectar north notebook nutmeg oasis oatmeal ocean octopus olive opera orange orchestra ostrich palace
pancake panda parachute parrot pasture pelican pencil penguin pharaoh photograph piano picnic pigeon
pillow pineapple pirate planet playground pony porcupine postcard potato pretzel pumpkin puzzle quartz
quilt rabbit radish raspberry raven rhubarb ribbon saffron salmon sapphire satellite scarecrow scooter
sheriff skeleton sled slipper snowflake sofa spinach squirrel stable summer sunflower sunset tailor
tambourine teapot telescope temple tennis thunder toast toothbrush topaz tractor treasure tropical
trumpet turtle typewriter umbrella unicorn vacation vanilla village violin walnut waterfall whale
whistle windmill wizard woodpecker xylophone yacht zebra
`.trim().split(/\s+/));

const CODE_LENGTH = 4;

/** Four words drawn at random: one of 2^32 codes. */
export const drawWords = () => Array.from(crypto.getRandomValues(new Uint8Array(CODE_LENGTH)), byte => CODE_WORDS[byte]);
