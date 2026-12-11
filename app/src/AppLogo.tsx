export function AppLogo() {
  return (
    <>
      <img
        className="brand-logo brand-logo-dark"
        src="./auracrypt-logo-white.svg"
        alt=""
        width={132}
        height={26}
        draggable={false}
      />
      <img
        className="brand-logo brand-logo-light"
        src="./auracrypt-logo-black.svg"
        alt=""
        width={132}
        height={26}
        draggable={false}
      />
    </>
  );
}
