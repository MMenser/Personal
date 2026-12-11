import InfoTip from "./InfoTip";
import { siteOrigin } from "./siteOrigin";

// "Pi / Netlify" in the first tagline row. The host serving this page is in its
// color with a dotted underline, like the skills (hover it for the info box);
// the other host is struck through.
const onPi = siteOrigin === "pi";

const ACTIVE = "underline decoration-dotted decoration-1 underline-offset-4 group-hover:decoration-solid";
const INACTIVE = "line-through text-neutral-400";
const YOURE_HERE = <span className="ml-1.5 font-normal text-neutral-400">(you're here)</span>;

const SiteOriginBadge = () => (
  <InfoTip
    content={
      <>
        <span className="block">
          <span className="font-semibold text-white">Pi{onPi && YOURE_HERE}</span>
          <span className="block">Full-functionality version hosted by my very own Raspberry Pi!</span>
        </span>
        <span className="mt-2 block">
          <span className="font-semibold text-white">Netlify{!onPi && YOURE_HERE}</span>
          <span className="block">A second, less fun copy hosted by Netlify in case my Pi is offline.</span>
        </span>
      </>
    }
  >
    <span style={{ color: "#FF1493" }}>hosted by</span>{" "}
    {/* Raspberry Pi red, and Netlify teal darkened to read on white */}
    <span className={onPi ? ACTIVE : INACTIVE} style={onPi ? { color: "#C51A4A" } : undefined}>Pi</span>
    {"  "}
    <span className={onPi ? INACTIVE : ACTIVE} style={onPi ? undefined : { color: "#00857A" }}>Netlify</span>
  </InfoTip>
);

export default SiteOriginBadge;
