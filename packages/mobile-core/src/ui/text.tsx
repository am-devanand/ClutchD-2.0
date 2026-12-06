import { Text, type TextProps } from "react-native";

import {
  colors,
  typography,
  type ColorToken,
  type TypographyToken,
} from "../theme/index.ts";

export interface AppTextProps extends TextProps {
  variant?: TypographyToken;
  tone?: ColorToken;
  align?: "left" | "center" | "right";
}

/** Text with the shared type scale. Font scaling stays enabled by default. */
export function AppText({
  variant = "body",
  tone = "ink",
  align,
  style,
  ...rest
}: AppTextProps) {
  return (
    <Text
      {...rest}
      style={[
        typography[variant],
        { color: colors[tone], textAlign: align },
        style,
      ]}
    />
  );
}
